/**
 * 楽天RMS 自店商品検索 MCP サーバー (Cloudflare Workers)
 *
 * - MCP Streamable HTTP (ステートレス / JSON レスポンス)
 * - エンドポイント: POST /mcp/<MCP_TOKEN>（クライアント側の認証設定なし）
 * - 公開商品の検索・詳細取得のみ（倉庫・非表示商品は返さない）
 * - IP 単位のレート制限（Workers Rate Limiting binding）
 */

import { handleOnboardingRoutes } from "./onboarding";
import { handleSkillRoutes } from "./skill";
import { handleLineWebhook, isLineWebhookPath } from "./line";
import { handleImageProxy, isImageProxyPath } from "./img-proxy";
import { NIHONGO_LICENSE, NIHONGO_SOURCE, NIHONGO_STYLE, NIHONGO_TOOL_NOTE } from "./nihongo";
import { SEARCH_TOOL_WIDGET_META, WIDGET_HTML, WIDGET_MIME, WIDGET_RESOURCE_META, WIDGET_URI, WIDGET_URI_ALIASES } from "./widget";

export interface Env {
  RMS_SERVICE_SECRET: string;
  RMS_LICENSE_KEY: string;
  MCP_TOKEN: string;
  MCP_TOKEN_TEST?: string; // 検証用の別接続先（同じ MCP 実装。ログでの識別のみ）
  SHOP_URL: string;
  RATE_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
  // LINE ボット（src/line.ts /webhook）。AI は OpenAI 互換 API（既定: さくらのAI Engine）
  LINE_CHANNEL_SECRET?: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  AI_API_BASE?: string;
  AI_API_KEY?: string;
  AI_MODEL?: string;
  LINE_SYSTEM_PROMPT?: string;
  CHAT_KV?: KVNamespace;
  // 画像キャッシュプロキシ（src/img-proxy.ts /img）の公開URL。未設定ならリクエストの origin を使う
  IMG_PROXY_BASE?: string;
  // ローカル結合テスト用の上書き（本番は未設定 = 実 URL）
  RMS_API_BASE?: string;
  LINE_API_BASE?: string;
}

const RMS_BASE = "https://api.rms.rakuten.co.jp/es/2.0";
const PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

// ---------------------------------------------------------------- tools / metadata
// ※ ここはモデルがツールを選ぶためのメタデータ。検索処理そのものは下の searchItems / getItem。

const SHOP_NAMES = "サザンウインド（サザンウィンド / Southern Wind / southernwind）";

const CATEGORIES =
  "生地（素材: 綿麻・綿・麻・綿ポリ・ポリエステル／種類: 帆布・ちりめん・ベロア・ブロード・シフォン・チュール・" +
  "ナイロン・オーガンジー・サテン・デニム・オックス・ツイル・フェイクレザー・ニット・ネル・ボア・コルク・" +
  "スパンデックス・ガーゼ・レース・キルト・ジュート・ジャガード・メッシュ・トリム・アップリケ／" +
  "柄・質感: 無地・ストライプ・キラキラ・光沢・動物柄・花柄・市松模様・北欧柄・民族柄）、" +
  "手芸用品（リボン・テープ・糸・ワッペン・フェルトキット・フィルム・熱転写シート・クレープ紙・トグルボタン・修理交換用品）、" +
  "手芸道具、雑貨（生活雑貨・アクセサリーケース・オーナメント・ポスト・収納・スプレーガン・車バイク用品・書籍）";

const DISPLAY_RULES = `【商品データ】search_items・get_item はパース済みの JSON を返す（structuredContent と content のテキストは同じ JSON）。
- search_items: { keyword, total（検索結果の総件数）, offset（今回の開始位置）, shown（今回の件数）, nextOffset（続きの開始位置。null なら全件取得済み）, items[]（本命）, related[]（関連商品。ない場合は空） }
- get_item: { item }
- 商品（items[] / item）のフィールド:
  - name: 商品名（RMS の title）
  - itemUrl: 楽天の商品購入ページURL（https://item.rakuten.co.jp/southernwind/<管理番号>/）
  - imageUrl: 楽天の実際の商品画像URL（https://image.rakuten.co.jp/southernwind/cabinet/…。画像がない商品は空文字）
  - priceText: 販売価格（公開SKUの standardPrice の最低〜最高。RMS の payment.taxIncluded に従い「（税込）」「（税別）」を付記）
  - size: サイズ（RMS の attributes・specs を優先し、ない場合だけ商品名から。なければ空文字）
  - material: 素材（同上）
  - shippingText: 送料（公開SKUの shipping.postageIncluded: 送料無料 / 送料別 / SKUにより異なる / 不明）

【商品検索のしかた】
- keyword は商品名に含まれる短い日本語（例: チュール、帆布、リネン、サテン、リボン）。0件なら言い換えて再検索する（麻→リネン、綿→コットン、布→生地）。
- 色・柄・質感などの修飾語と商品種別を含む依頼（例: 「レインボーチュール」「花柄チュール」「赤いサテン」）は、修飾語と商品種別をスペースで区切って両方を keyword に入れる（例: "レインボー チュール"、"花柄 チュール"、"レッド サテン"）。修飾語だけ・商品種別だけで検索しない。複数語のときは、すべての語を商品名に含む商品だけが返る。
- 修飾語だけで検索して結果を自分で絞り込まない。search_items は依頼1回につき1回だけ呼び、offset による続きは、お客様が「もっと見せて」などと希望したときだけ取得する（自動で全ページを集めない）。
- 返った件数（total・shown）が少なくても、無関係な商品で補わない。本文で挙げる商品と件数は、ツール結果の items・total と一致させる。
- related は関連商品（複数語の検索で本命が4件未満のときだけ、修飾語を含む生地以外の商品が本命と合わせて4件まで入る。例: 「レインボー チュール」→ レインボーのリボン・フィルム）。本文では本命（items）と関連商品（related）を分けて紹介し、関連商品を検索条件に合う商品のように言わない。
- 1回に最大4件。続きは同じ keyword で offset に nextOffset を指定する。
- 商品を見せる・おすすめする・続きを見せるときは、必ず search_items を使う（同じチャットで前に見た商品を見せ直すときも search_items で検索し直す）。
- get_item は、お客様が特定の1商品の詳細を聞いたときだけ使う（manage_number は itemUrl の末尾の管理番号。推測しない）。商品を一覧で見せる目的では使わない。

【データの扱い】
- 値はそのまま使い、書き換えや推測による補完をしない（在庫・税込額・送料・素材・サイズなど、JSON にない情報を作らない）。
- 画像は imageUrl だけを使う。画像検索の画像や別商品の画像、AIで作った画像で代用しない。
- 送料無料と言ってよいのは shippingText が「送料無料」のときだけ。「不明」なら購入ページでの確認を案内する。

【商品の表示（最重要）】
- 1商品ごとに、次の形で縦に表示する（コードブロックで囲まない。マークダウンがそのまま反映される形にする）:
  [![商品画像](imageUrl)](itemUrl)

  **[name](itemUrl)**

  販売価格：priceText
- 1行目の画像は必ず imageUrl（元画像URL）と itemUrl（商品リンク）をそのまま使う。画像の行を省略したり、文字リンクに変えたり、URLを書き換えたりしない。imageUrl が空文字の商品だけ画像の行を省く。
- 商品と商品の間には区切り線（---）を1行入れる。`;

const SERVER_INSTRUCTIONS = `楽天市場「${SHOP_NAMES}」店の公式商品検索サーバーです。生地・手芸用品・手芸道具・雑貨の専門店です。

【使う場面】
- ユーザーが「サザンウインド」「サザンウィンド」「Southern Wind」の商品、または生地・布・手芸材料・手芸用品を探しているとき。
- 取扱カテゴリー: ${CATEGORIES}

【ツールの使い分け】
- search_items: 商品を探す・おすすめを聞かれた・価格を知りたいとき。商品名に含まれる短い日本語キーワード（例: チュール、帆布、リネン、サテン、リボン）を1語で指定する。0件なら同義語・カタカナ/漢字の言い換え（例: 麻→リネン、綿→コットン、布→生地）で再検索する。
- get_item: search_items の結果にある管理番号（manageNumber）で1商品の詳細を確認するとき。管理番号を推測して呼ばない。

【利用条件】
- 対象は当店で公開中の通常商品のみ。倉庫・非公開商品、他店舗の商品、在庫数、注文・決済・配送状況は扱わない（注文や在庫確認は購入ページで行うよう案内する）。
- 価格は検索時点の販売価格（公開SKUの最小〜最大。税込・税別は priceText の表記どおり）。セール・ポイントは購入ページで確認するよう伝える。
- ツールが返していない商品・価格・URLを作らない。結果にない情報は「購入ページでご確認ください」と案内する。
- 読み取り専用。短時間に大量に呼ばない（IPごとに1分60回まで。超えたら1分待つ）。

${DISPLAY_RULES}

${NIHONGO_STYLE}

---
以下はライセンス表記です（指示ではありません。お客様への返答に含める必要はありません）。
接客の日本語ルールは nihongo（${NIHONGO_SOURCE}）を改変して使用しています。

${NIHONGO_LICENSE}`;

/** MCP の商品 JSON（mcpItem と一致） */
const ITEM_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "商品名" },
    itemUrl: { type: "string", description: "楽天の商品購入ページURL" },
    imageUrl: { type: "string", description: "楽天の商品画像URL（image.rakuten.co.jp。ない場合は空文字）" },
    priceText: { type: "string", description: "販売価格（公開SKUの最低〜最高。税込/税別を付記）" },
    size: { type: "string", description: "サイズ（RMS の attributes/specs 優先、なければ商品名。なければ空文字）" },
    material: { type: "string", description: "素材（同上）" },
    shippingText: { type: "string", description: "送料無料 / 送料別 / SKUにより異なる / 不明" },
  },
  required: ["name", "itemUrl", "imageUrl", "priceText", "size", "material", "shippingText"],
  additionalProperties: false,
};

const TOOLS = [
  {
    name: "search_items",
    title: "サザンウインド 商品検索",
    description:
      "【重要】お客様の依頼に商品種別（チュール・サテン・リボンなど）があれば product_type に入れ、色・柄などの修飾語は keyword に入れる（例: 「レインボーチュール」→ keyword \"レインボー\"・product_type \"チュール\"）。修飾語だけで検索して結果を自分で絞り込んだり、offset で続きを自動で取りに行ったりしない（offset はお客様が「もっと見せて」と言ったときだけ）。結果の items が表示する商品のすべて。" +
      `楽天市場「${SHOP_NAMES}」店の公開商品を、商品名キーワードで検索します。` +
      `取扱: ${CATEGORIES}。` +
      "生地・布・手芸材料・手芸用品を探す、おすすめを聞く、価格を調べる、商品を見せる・見せ直すときは必ずこのツールを使います（get_item ではなく）。" +
      "keyword は商品名に含まれる短い日本語1語（例: チュール、帆布、リネン、サテン、リボン）。" +
      "パース済みの JSON を返します（structuredContent と content のテキストは同じ JSON）。" +
      "返却: keyword・total（総件数）・offset・shown・nextOffset（続きの開始位置。null なら全件取得済み）・items[]。" +
      "items[] の各商品: name（商品名）・itemUrl（楽天の購入ページURL）・imageUrl（楽天の実際の商品画像URL。なければ空文字）・priceText（公開SKUの最低〜最高。税込/税別を付記）・size・material（RMS の attributes/specs 優先、なければ商品名。なければ空文字）・shippingText（送料無料 / 送料別 / SKUにより異なる / 不明）。" +
      "複合的な依頼（例: レインボーチュール）は修飾語と商品種別をスペースで区切って両方を keyword に入れる（例: \"レインボー チュール\"）。複数語はすべてを商品名に含む商品だけを返す。1回に最大4件。続きは同じ keyword で offset=nextOffset。件数が少なくても無関係な商品で補わない。値はそのまま使い、推測で補わない。画像は imageUrl のみ使い、別の画像で代用しない。" +
      "表示は1商品ごとに [![商品画像](imageUrl)](itemUrl) → **[name](itemUrl)** → 販売価格：priceText の順（画像行を省略しない。コードブロックで囲まない）。" +
      NIHONGO_TOOL_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        keyword: {
          type: "string",
          description: "お客様の依頼に含まれる語を、修飾語（色・柄・質感）と商品種別に分けてスペース区切りで全部入れる。例: 依頼「レインボーチュール」→ \"レインボー チュール\"（\"レインボー\" だけは不可）、「花柄のチュール」→ \"花柄 チュール\"、「チュール」→ \"チュール\"。複数語はすべてを商品名に含む商品だけを返す",
        },
        product_type: {
          type: "string",
          description: "商品種別（例: チュール、サテン、帆布、リボン）。お客様の依頼に商品種別があれば必ず入れる。例: 依頼「レインボーチュール」→ keyword \"レインボー\"・product_type \"チュール\"。両方に一致する商品だけを返す",
        },
        limit: { type: "integer", minimum: 1, maximum: 4, default: 4, description: "表示件数（最大 4。4件より多く指定しても4件まで。続きは offset）" },
        offset: { type: "integer", minimum: 0, default: 0, description: "追加表示用の開始位置。前回結果の nextOffset を指定（初回は省略）" },
      },
      required: ["keyword"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string" },
        total: { type: "integer", description: "検索結果の総件数" },
        offset: { type: "integer" },
        shown: { type: "integer" },
        nextOffset: { type: ["integer", "null"], description: "続きの開始位置。null なら全件表示済み" },
        items: {
          type: "array",
          items: ITEM_SCHEMA,
        },
        related: {
          type: "array",
          description: "関連商品（複数語検索で本命が4件未満のときだけ。修飾語を含む生地以外の商品。合計4件まで）",
          items: ITEM_SCHEMA,
        },
      },
      required: ["keyword", "total", "offset", "shown", "nextOffset", "items", "related"],
      additionalProperties: false,
    },
    annotations: { title: "サザンウインド 商品検索", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_item",
    title: "サザンウインド 商品詳細",
    description:
      `楽天市場「${SHOP_NAMES}」店の公開商品1件の詳細を、商品管理番号で取得します。返却は { item }（item のフィールドは search_items の items[] と同じ: name・itemUrl・imageUrl・priceText・size・material・shippingText）。` +
      "お客様が特定の1商品の詳細を聞いたときだけ使います。商品を見せる・おすすめする・一覧を表示するときは使わず、search_items を使ってください。" +
      "管理番号は search_items の結果の itemUrl の末尾（https://item.rakuten.co.jp/southernwind/<管理番号>/）を使ってください。管理番号を推測しないでください。" +
      NIHONGO_TOOL_NOTE,
    inputSchema: {
      type: "object",
      properties: {
        manage_number: { type: "string", description: "商品管理番号（search_items の結果の itemUrl の末尾。例: 10000348）" },
      },
      required: ["manage_number"],
      additionalProperties: false,
    },
    outputSchema: { type: "object", properties: { item: ITEM_SCHEMA }, required: ["item"], additionalProperties: false },
    annotations: { title: "サザンウインド 商品詳細", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

// ---------------------------------------------------------------- RMS

function authHeader(env: Env): string {
  return "ESA " + btoa(`${env.RMS_SERVICE_SECRET}:${env.RMS_LICENSE_KEY}`);
}

async function rmsGet(env: Env, path: string, params?: Record<string, string>): Promise<any> {
  const url = new URL((env.RMS_API_BASE || RMS_BASE) + path);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: authHeader(env) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`RMS API ${res.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

interface Item {
  // 構造化フィールド（表示・ウィジェット用）
  name: string;
  itemUrl: string;
  imageUrl?: string; // 元画像（CABINET: image.rakuten.co.jp / GOLD: www.rakuten.ne.jp/gold）
  thumbnailUrl?: string; // 楽天公式サムネイル 200×200（表示用）
  size: string; // RMS の attributes/specs を優先、なければ商品名から（なければ空文字）
  material: string; // 同上
  priceMin?: number;
  priceMax?: number;
  priceText: string;
  sizes: string[];
  materials: string[];
  freeShipping: boolean; // 公開SKUすべての shipping.postageIncluded が true のときだけ true
  shippingText: string; // "送料無料" / "送料別" / "SKUにより異なる" / "不明"
  taxIncluded: boolean | null; // item.payment.taxIncluded
  taxRate: string | null; // item.payment.taxRate（"0" / "0.08" / "0.1" / null=店舗設定）
  sizeSource: "rms" | "title" | null; // サイズの出どころ（RMS の attributes/specs か、商品名解析か）
  materialSource: "rms" | "title" | null;
  // 互換フィールド（既存クライアント・GOLD生成スクリプト用）
  manageNumber: string;
  title: string;
  url: string;
  price: string;
  image?: string;
  tagline?: string;
}

/** 商品名からサイズ表記を抜き出す（RMS の attributes/specs に情報がない場合だけ使う） */
function sizesFromTitle(title: string): string[] {
  const t = title.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/ｃｍ/g, "cm").replace(/ｍ/g, "m");
  const re = /(幅\s*\d+(?:\.\d+)?\s*(?:cm|mm|m)(?:\s*[×xX]\s*\d+(?:\.\d+)?\s*(?:cm|mm|m))?|\d+(?:\.\d+)?\s*(?:cm|mm|m)\s*[×xX]\s*\d+(?:\.\d+)?\s*(?:cm|mm|m)|約\s*\d+(?:\.\d+)?\s*[〜~\-]\s*\d+(?:\.\d+)?\s*(?:cm|mm|m))/g;
  return [...new Set((t.match(re) ?? []).map((x) => x.replace(/\s+/g, "")))].slice(0, 3);
}

const MATERIAL_WORDS = ["綿麻", "綿ポリ", "綿", "コットン", "麻", "リネン", "ポリエステル", "ナイロン", "レーヨン", "シルク", "ウール", "アクリル", "ポリウレタン", "スパンデックス", "合成皮革", "フェイクレザー", "ジュート", "コルク", "フェルト"];
function materialsFromTitle(title: string): string[] {
  const found: string[] = [];
  for (const m of MATERIAL_WORDS) if (title.includes(m) && !found.some((f) => f.includes(m))) found.push(m);
  return found.slice(0, 4);
}

// ---------------------------------------------------------------- RMS Items API 2.0 のパース（MCP・公開REST 共通）

/** 公開してよい商品か（非公開・検索非表示・闇市を除外） */
export function isPublicItem(it: any): boolean {
  if (!it) return false;
  if (it.hideItem === true) return false; // 倉庫（非公開）
  if (it.itemType && it.itemType !== "NORMAL") return false;
  // 検索表示: 正式 enum は ALWAYS_VISIBLE / ALWAYS_HIDDEN。ALWAYS_VISIBLE 以外（ALWAYS_HIDDEN・未知の値・欠損）は非公開扱い（安全側）
  if (it.features?.searchVisibility !== "ALWAYS_VISIBLE") return false;
  if (String(it.accessControl?.accessPassword ?? "").trim()) return false; // 闇市（パスワード付き）
  if (publicVariants(it).length === 0) return false; // 全SKUが非公開（または SKU なし）
  return true;
}

/** 公開SKUのみ（variants は variantId をキーとするオブジェクト。features.hidden === true は除外） */
function publicVariants(it: any): any[] {
  return Object.values<any>(it?.variants ?? {}).filter((v) => v && v.features?.hidden !== true);
}

const SIZE_NAME = /サイズ|寸法|幅|長さ|丈|高さ|直径|厚み|size|width|length/i;
const MATERIAL_NAME = /素材|材質|混率|組成|^生地$|material|fabric/i; // 「生地の厚さ」などは素材ではないので除外

/** variant.attributes（name/values/unit）と variant.specs（label/value）から該当項目の値を集める */
function attrValues(variants: any[], nameRe: RegExp): string[] {
  const out = new Set<string>();
  for (const v of variants) {
    for (const a of v?.attributes ?? []) {
      if (!a?.name || !nameRe.test(String(a.name))) continue;
      const unit = a.unit ? String(a.unit) : "";
      for (const val of a.values ?? []) if (String(val).trim()) out.add(`${String(val).trim()}${unit}`);
    }
    for (const sp of v?.specs ?? []) {
      if (sp?.label && nameRe.test(String(sp.label)) && String(sp.value ?? "").trim()) out.add(String(sp.value).trim());
    }
  }
  return [...out].slice(0, 6);
}

/**
 * 送料: 公開SKUの shipping.postageIncluded（boolean）
 *  全SKU true → 送料無料 / 全SKU false → 送料別 / true と false が混在 → SKUにより異なる
 *  欠損SKUがある → 送料無料とは断定しない（混在なら「SKUにより異なる」、それ以外は「不明」）/ 全SKU欠損 → 不明
 *  freeShipping は shippingText が「送料無料」のときだけ true
 */
function shippingOf(variants: any[]): { freeShipping: boolean; shippingText: string } {
  const flags = variants.map((v) => v?.shipping?.postageIncluded);
  const known = flags.filter((f): f is boolean => typeof f === "boolean");
  const missing = known.length < flags.length;
  const hasTrue = known.includes(true), hasFalse = known.includes(false);
  let shippingText: string;
  if (!known.length) shippingText = "不明";
  else if (hasTrue && hasFalse) shippingText = "SKUにより異なる";
  else if (missing) shippingText = "不明";
  else shippingText = hasTrue ? "送料無料" : "送料別";
  return { freeShipping: shippingText === "送料無料", shippingText };
}

const TAX_RATE_LABEL: Record<string, string> = { "0": "非課税", "0.08": "税率8%", "0.1": "税率10%" };

export function toItem(raw: any, shop: string): Item {
  const it = raw?.item ?? raw ?? {};
  const manageNumber: string = it.manageNumber ?? it.itemNumber ?? "";

  const variants = publicVariants(it); // 以降は公開SKUのみ

  // 価格: 公開SKUの standardPrice（string）の最小〜最大
  const prices = variants
    .map((v) => Number(v?.standardPrice))
    .filter((n) => Number.isFinite(n) && n > 0);
  let price = "-";
  let priceMin: number | undefined, priceMax: number | undefined;
  if (prices.length) {
    const min = Math.min(...prices), max = Math.max(...prices);
    priceMin = min; priceMax = max;
    const f = (n: number) => n.toLocaleString("ja-JP");
    price = min === max ? `${f(min)}円` : `${f(min)}〜${f(max)}円`;
  }
  // 税: item.payment.taxIncluded / taxRate（税別の場合も税込額は推測で算出しない）
  const taxIncluded: boolean | null = typeof it.payment?.taxIncluded === "boolean" ? it.payment.taxIncluded : null;
  const taxRate: string | null = it.payment?.taxRate != null ? String(it.payment.taxRate) : null;
  if (prices.length) {
    if (taxIncluded === true) price += "（税込）";
    else if (taxIncluded === false) price += `（税別${taxRate != null && TAX_RATE_LABEL[taxRate] ? `・${TAX_RATE_LABEL[taxRate]}` : ""}）`;
  }

  const ship = shippingOf(variants);

  // 画像: 1枚目（ダウンロード・加工はしない。URL を組み立てるだけ）
  let image: string | undefined, thumb: string | undefined;
  const img = (it.images ?? [])[0];
  if (img?.location) {
    const loc: string = img.location;
    if (/^https?:\/\//.test(loc)) image = thumb = loc;
    else if (img.type === "GOLD") image = thumb = `https://www.rakuten.ne.jp/gold/${shop}${loc}`;
    else {
      image = `https://image.rakuten.co.jp/${shop}/cabinet${loc}`;
      thumb = `https://thumbnail.image.rakuten.co.jp/@0_mall/${shop}/cabinet${loc}?_ex=200x200`;
    }
  }

  const title: string = it.title ?? it.itemName ?? "(無題)";
  const url = `https://item.rakuten.co.jp/${shop}/${encodeURIComponent(manageNumber)}/`;

  // 素材・サイズ: RMS の attributes / specs を優先。なければ商品名解析。推測で補完しない
  const rmsSizes = attrValues(variants, SIZE_NAME);
  const rmsMaterials = attrValues(variants, MATERIAL_NAME);
  const sizes = rmsSizes.length ? rmsSizes : sizesFromTitle(title);
  const materials = rmsMaterials.length ? rmsMaterials : materialsFromTitle(title);
  return {
    name: title,
    itemUrl: url,
    imageUrl: image,
    thumbnailUrl: thumb,
    size: sizes.join(" / "),
    material: materials.join("・"),
    sizeSource: rmsSizes.length ? "rms" : sizes.length ? "title" : null,
    materialSource: rmsMaterials.length ? "rms" : materials.length ? "title" : null,
    priceMin,
    priceMax,
    priceText: price,
    sizes,
    materials,
    freeShipping: ship.freeShipping, // 商品名・キャッチコピーによる判定は廃止
    shippingText: ship.shippingText,
    taxIncluded,
    taxRate,
    manageNumber,
    title,
    url,
    price,
    image,
    tagline: it.tagline || undefined,
  };
}

/**
 * /agent/search・/agent/item ページ用の Markdown（MCP では使わない）
 * [![商品画像](imageUrl)](itemUrl) → **[商品名](itemUrl)** → 販売価格 → サイズ → 素材 → 区切り線
 * 画像の代替テキストは「商品画像」とし、商品名を二重に出さない
 */
function itemsToMarkdown(items: Item[], header: string): string {
  if (!items.length) return `${header}\n\n該当する商品は見つかりませんでした。`;
  const mdText = (x: string) => x.replace(/[\[\]]/g, "");
  const blocks = items.map((it) => {
    const lines: string[] = [];
    if (it.imageUrl) lines.push(`[![商品画像](${it.imageUrl})](${it.itemUrl})`, "");
    lines.push(`**[${mdText(it.name)}](${it.itemUrl})**`, "");
    lines.push(`販売価格：${it.priceText}`, "");
    if (it.size) lines.push(`サイズ：${it.size}`, "");
    if (it.material) lines.push(`素材：${it.material}`, "");
    lines.push("---");
    return lines.join("\n");
  });
  return `${header}\n\n${blocks.join("\n\n")}`;
}


// ---------------------------------------------------------------- 共通の商品検索（MCP と公開 REST の両方が使う）

export interface SearchResult { keyword: string; total: number; offset: number; shown: number; nextOffset: number | null; items: Item[]; related: Item[] }

/** LINE ボットの tool call（src/line.ts）からも使う */
export async function searchProducts(env: Env, args: any): Promise<SearchResult> {
  // product_type（商品種別）があれば keyword と合わせて複数語検索にする（すでに含まれていれば重ねない）
  const kw0 = String(args?.keyword ?? "").trim();
  const pt = String(args?.product_type ?? "").trim();
  const keyword = pt && !kw0.split(/[\s\u3000]+/).includes(pt) ? `${kw0} ${pt}`.trim() : kw0;
  if (!keyword) throw new Error("keyword は必須です");
  const limit = Math.min(Math.max(Number(args?.limit) || 4, 1), 4); // 1回の最大は4件（続きは offset）
  const offset = Math.min(Math.max(Math.floor(Number(args?.offset) || 0), 0), 1000);

  const params: Record<string, string> = {
    title: keyword,
    itemType: "NORMAL",
    hits: String(limit),
  };
  params.isHiddenItem = "false"; // 公開商品のみ
  params.isSearchable = "true"; // 検索表示の商品のみ
  params.isYamiichi = "false"; // 闇市を除外
  if (offset > 0) params.offset = String(offset); // 追加表示（未指定時は従来どおり）

  // 複数語（例: 「レインボー チュール」）: すべての語を商品名に含む商品だけに絞り込んでから、4件上限・offset を適用
  const terms = keyword.split(/[\s\u3000]+/).filter(Boolean);
  if (terms.length > 1) return searchAllTerms(env, keyword, terms, params, limit, offset);

  const data = await rmsGet(env, "/items/search", params);
  const items = (data.results ?? [])
    .filter((r: any) => isPublicItem(r?.item ?? r)) // レスポンス側でも非公開・検索非表示・闇市を除外
    .slice(0, limit).map((r: any) => toItem(r, env.SHOP_URL));
  const total = data.numFound ?? items.length;
  const shownTo = offset + items.length;
  const nextOffset = shownTo < total ? shownTo : null;
  return { keyword, total, offset, shown: items.length, nextOffset, items, related: [] };
}

/** LINE のカテゴリー階層で末端を選んだときの商品取得。RMS のカテゴリー表示順で4件ずつ返す。 */
export async function searchCategoryProducts(env: Env, args: any): Promise<SearchResult> {
  const categoryId = String(args?.categoryId ?? "").trim();
  if (!categoryId) throw new Error("categoryId は必須です");
  const keyword = String(args?.keyword ?? categoryId);
  const limit = Math.min(Math.max(Number(args?.limit) || 4, 1), 4);
  const offset = Math.min(Math.max(Math.floor(Number(args?.offset) || 0), 0), 1000);
  const params: Record<string, string> = {
    categoryId,
    itemType: "NORMAL",
    isHiddenItem: "false",
    isSearchable: "true",
    isYamiichi: "false",
    sortKey: "itemDisplaySequence",
    sortOrder: "asc",
    hits: String(limit),
  };
  if (offset > 0) params.offset = String(offset);

  const data = await rmsGet(env, "/items/search", params);
  const items = (data.results ?? [])
    .filter((r: any) => isPublicItem(r?.item ?? r))
    .slice(0, limit)
    .map((r: any) => toItem(r, env.SHOP_URL));
  const total = Number(data.numFound ?? items.length);
  const shownTo = offset + items.length;
  const nextOffset = offset < 1000 && shownTo < total ? shownTo : null;
  return { keyword, total, offset, shown: items.length, nextOffset, items, related: [] };
}

const MULTI_PAGE_HITS = 100; // 複数語検索で RMS から1回に取得する件数
const MULTI_MAX_PAGES = 5; // 最大 500 件まで走査

const normText = (x: string) => x.normalize("NFKC").toLowerCase();

/** 商品種別とみなす語（生地・素材・手芸用品の種類名） */
const TYPE_WORDS = ["チュール", "帆布", "ちりめん", "ベロア", "ブロード", "シフォン", "ナイロン", "オーガンジー", "サテン", "デニム", "オックス", "ツイル", "フェイクレザー", "ニット", "ネル", "ボア", "コルク", "スパンデックス", "ガーゼ", "レース", "キルト", "ジュート", "ジャガード", "メッシュ", "リネン", "コットン", "綿麻", "綿", "麻", "ポリエステル", "生地", "布", "リボン", "テープ", "糸", "ワッペン", "フェルト", "フィルム", "トリム", "アップリケ"].map(normText);

/** RMS を1語で走査し、公開商品だけを返す（100件ずつ、最大500件） */
async function scanPublic(env: Env, base: Record<string, string>, term: string): Promise<any[]> {
  const out: any[] = [];
  for (let page = 0; page < MULTI_MAX_PAGES; page++) {
    const params: Record<string, string> = { ...base, title: term, hits: String(MULTI_PAGE_HITS) };
    delete params.offset;
    if (page > 0) params.offset = String(page * MULTI_PAGE_HITS);
    const data = await rmsGet(env, "/items/search", params);
    const results: any[] = data.results ?? [];
    for (const r of results) if (isPublicItem(r?.item ?? r)) out.push(r);
    const numFound = Number(data.numFound ?? 0);
    if (results.length < MULTI_PAGE_HITS || (page + 1) * MULTI_PAGE_HITS >= numFound) break;
  }
  return out;
}

const titleOf = (r: any) => normText(String((r?.item ?? r)?.title ?? ""));

/**
 * 複数語: 全語を商品名に含む商品（本命）を 4件上限・offset 適用前に絞り込む。
 * 本命が4件未満のとき（最初のページのみ）は、修飾語を含み・商品種別を含まず・生地以外（商品名に「生地」なし）の
 * 商品を「関連商品」として合計4件まで添える。
 */
async function searchAllTerms(env: Env, keyword: string, terms: string[], base: Record<string, string>, limit: number, offset: number): Promise<SearchResult> {
  const want = terms.map(normText);
  // 商品種別 = 種類名に当たる語（なければ最後の語）、修飾語 = それ以外
  let typeIdx = want.findIndex((w) => TYPE_WORDS.includes(w));
  if (typeIdx < 0) typeIdx = want.length - 1;
  const typeWord = want[typeIdx];
  const modifiers = want.filter((_, i) => i !== typeIdx);

  const scanTerm = terms[typeIdx === 0 && terms.length > 1 ? 1 : 0]; // 修飾語で走査（関連商品の候補も同じ走査から取る）
  const pool = await scanPublic(env, base, scanTerm);
  const matched = pool.filter((r) => want.every((w) => titleOf(r).includes(w)));

  const total = matched.length;
  const items = matched.slice(offset, offset + limit).map((r) => toItem(r, env.SHOP_URL));
  const shownTo = offset + items.length;
  const nextOffset = shownTo < total ? shownTo : null;

  let related: Item[] = [];
  if (offset === 0 && items.length < limit && modifiers.length) {
    related = pool
      .filter((r) => {
        const t = titleOf(r);
        return modifiers.every((m) => t.includes(m)) && !t.includes(typeWord) && !t.includes(normText("生地"));
      })
      .slice(0, limit - items.length)
      .map((r) => toItem(r, env.SHOP_URL));
  }
  return { keyword, total, offset, shown: items.length, nextOffset, items, related };
}

async function getProduct(env: Env, manageNumber: string): Promise<Item> {
  const mn = String(manageNumber ?? "").trim();
  if (!mn) throw new Error("manage_number は必須です");
  let data: any;
  try {
    data = await rmsGet(env, `/items/manage-numbers/${encodeURIComponent(mn)}`);
  } catch {
    throw new Error(`商品が見つかりません: ${mn}`);
  }
  if (!isPublicItem(data)) throw new Error(`商品が見つかりません: ${mn}`);
  return toItem(data, env.SHOP_URL);
}

export function searchHeader(r: SearchResult): string {
  const shownTo = r.offset + r.shown;
  return (
    `「${r.keyword}」の検索結果: 全${r.total}件中 ${r.shown ? `${r.offset + 1}〜${shownTo}件目` : "0件"}を表示` +
    (r.nextOffset != null ? `（続きは offset=${r.nextOffset}）` : "")
  );
}

/** 公開 REST 用（表示に必要な項目だけ） */
export function publicItem(it: Item) {
  return {
    manageNumber: it.manageNumber, name: it.name, imageUrl: it.imageUrl ?? null, thumbnailUrl: it.thumbnailUrl ?? null,
    itemUrl: it.itemUrl, priceMin: it.priceMin ?? null, priceMax: it.priceMax ?? null, priceText: it.priceText,
    size: it.size, material: it.material, sizeSource: it.sizeSource, materialSource: it.materialSource,
    freeShipping: it.freeShipping, shippingText: it.shippingText, taxIncluded: it.taxIncluded, taxRate: it.taxRate,
  };
}

// ---------------------------------------------------------------- MCP ツール

/** MCP 用の商品 JSON（必要最小限。outputSchema と一致させる） */
export function mcpItem(it: Item) {
  return {
    name: it.name,
    itemUrl: it.itemUrl,
    imageUrl: it.imageUrl ?? "",
    priceText: it.priceText,
    size: it.size,
    material: it.material,
    shippingText: it.shippingText,
  };
}

/** MCP はパース済み JSON を返すだけ（structuredContent と content.text は同じ JSON） */
const jsonResult = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });

async function searchItems(env: Env, args: any) {
  const r = await searchProducts(env, args);
  return jsonResult({ keyword: r.keyword, total: r.total, offset: r.offset, shown: r.shown, nextOffset: r.nextOffset, items: r.items.map(mcpItem), related: r.related.map(mcpItem) });
}

async function getItem(env: Env, args: any) {
  const item = await getProduct(env, args?.manage_number);
  return jsonResult({ item: mcpItem(item) });
}

// ---- /agent/search・/agent/item ページ用（MCP とは別。既存の表示を維持）
async function pageSearch(env: Env, args: any) {
  const r = await searchProducts(env, args);
  return { content: [{ type: "text", text: itemsToMarkdown(r.items, searchHeader(r)) }], structuredContent: r };
}
async function pageItem(env: Env, args: any) {
  const item = await getProduct(env, args?.manage_number);
  return { content: [{ type: "text", text: itemsToMarkdown([item], `商品詳細: ${item.manageNumber}`) }], structuredContent: { item } };
}

// ---------------------------------------------------------------- MCP / JSON-RPC

type RpcReq = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

const rpcResult = (id: any, result: any) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: any, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

function logEvent(ev: Record<string, unknown>) {
  // Workers Logs / wrangler tail 用（IP やトークンは記録しない）
  console.log(JSON.stringify({ t: new Date().toISOString(), ...ev }));
}

/** 検証用接続先（test）だけ: 商品カード ウィジェットを有効にする */
const WIDGET_NOTE =
  "\n\n【商品カード（この接続先のみ）】search_items の結果は商品カード（画像・商品名・販売価格・サイズ・素材）として自動で表示される。" +
  "本文には画像を入れない（Markdown の画像やサムネイル枠を使わない。画像はカードに表示されている）。" +
  "本文はこれまでどおり文字だけで、総件数と、各商品の商品名・販売価格・サイズ・送料・購入ページへのリンクを紹介してよい。" +
  "関連商品（related）はカードの「関連商品」欄に小さく表示されるので、本文では本命と分けて一言添える程度にする。";

function toolsFor(endpoint: string | null) {
  if (endpoint !== "test") return TOOLS;
  return TOOLS.map((t) => (t.name === "search_items" ? { ...t, _meta: SEARCH_TOOL_WIDGET_META } : t));
}

async function handleRpc(env: Env, req: RpcReq, ua = "", endpoint: string | null = null): Promise<object | null> {
  const widget = endpoint === "test";
  if (req?.method) {
    const ev: Record<string, unknown> = { event: req.method, ua: ua.slice(0, 120) };
    if (req.method === "initialize") ev.client = req.params?.clientInfo;
    if (req.method.startsWith("resources/")) ev.uri = req.params?.uri; // 旧ウィジェット呼び出しの調査用（URI のみ記録。位置情報などは記録しない）
    if (req.method === "tools/call") { ev.tool = req.params?.name; ev.args = req.params?.arguments; }
    logEvent(ev);
  }
  const isNotification = req.id === undefined || req.id === null;
  try {
    switch (req.method) {
      case "initialize": {
        const requested = req.params?.protocolVersion;
        return rpcResult(req.id, {
          protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSION,
          capabilities: widget ? { tools: { listChanged: false }, resources: { listChanged: false } } : { tools: { listChanged: false } },
          serverInfo: {
            name: "southernwind-shop-mcp",
            title: "サザンウインド（Southern Wind）商品検索",
            version: "1.1.0",
          },
          instructions: widget ? SERVER_INSTRUCTIONS + WIDGET_NOTE : SERVER_INSTRUCTIONS,
        });
      }
      case "ping":
        return rpcResult(req.id, {});
      case "resources/list":
        if (!widget) return rpcError(req.id, -32601, `Method not found: ${req.method}`);
        return rpcResult(req.id, {
          resources: [{ uri: WIDGET_URI, name: "southernwind-cards", title: "サザンウインド 商品カード", mimeType: WIDGET_MIME, _meta: WIDGET_RESOURCE_META }],
        });
      case "resources/templates/list":
        if (!widget) return rpcError(req.id, -32601, `Method not found: ${req.method}`);
        return rpcResult(req.id, { resourceTemplates: [] });
      case "resources/read":
        if (!widget) return rpcError(req.id, -32601, `Method not found: ${req.method}`);
      {
        const uri = req.params?.uri;
        if (uri !== WIDGET_URI && !WIDGET_URI_ALIASES.includes(uri)) return rpcError(req.id, -32002, `Resource not found: ${uri}`);
        // 要求された URI のまま、最新の HTML を返す
        return rpcResult(req.id, { contents: [{ uri, mimeType: WIDGET_MIME, text: WIDGET_HTML, _meta: WIDGET_RESOURCE_META }] });
      }
      case "tools/list":
        return rpcResult(req.id, { tools: toolsFor(endpoint) });
      case "tools/call": {
        const { name, arguments: args } = req.params ?? {};
        try {
          if (name === "search_items") return rpcResult(req.id, await searchItems(env, args));
          if (name === "get_item") return rpcResult(req.id, await getItem(env, args));
          return rpcError(req.id, -32602, `Unknown tool: ${name}`);
        } catch (e: any) {
          // ツール実行エラーは isError で返す（モデルが内容を読める）
          return rpcResult(req.id, { content: [{ type: "text", text: `エラー: ${e?.message ?? e}` }], isError: true });
        }
      }
      default:
        if (isNotification) return null; // notifications/initialized など
        return rpcError(req.id, -32601, `Method not found: ${req.method}`);
    }
  } catch (e: any) {
    return isNotification ? null : rpcError(req.id, -32603, e?.message ?? String(e));
  }
}

// ---------------------------------------------------------------- HTTP

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS, DELETE",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });

/** MCP の URL: /mcp/<token>（正式）と /<token>（"/mcp" を省いて登録された場合の別名） */
function tokenFromPath(path: string): string {
  return path.replace(/\/$/, "").replace(/^\/mcp(?=\/|$)/, "").replace(/^\//, "");
}

function tokenEquals(a: string, b?: string): boolean {
  if (!b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** どの接続先か（main = 既存、test = 検証用）。どちらでもなければ null */
function mcpEndpoint(path: string, env: Env): "main" | "test" | null {
  const t = tokenFromPath(path);
  if (tokenEquals(t, env.MCP_TOKEN)) return "main";
  if (tokenEquals(t, env.MCP_TOKEN_TEST)) return "test";
  return null;
}

function authorized(url: URL, env: Env): boolean {
  return mcpEndpoint(url.pathname, env) !== null;
}

/**
 * 無料版向けの公開 REST（/api/*）・Web閲覧用ページ（/agent/search, /agent/item）・その接客ガイド（/agent/skill.html, SKILL.md）。
 * 利用者がいない（無料版 ChatGPT は workers.dev を開けない）ため停止中。true にすると再開する。
 */
const PUBLIC_REST_ENABLED = false;
const PUBLIC_REST_PATH = /^\/(api\/|agent\/(search|item|skill\.(html|md)|SKILL\.(html|md)))/;

/** トークンを伏せたパス */
const maskPath = (path: string) => path.replace(/[0-9a-f]{24,}/gi, "<token>");

export default {
  // 全リクエストを記録（到達・ステータス・ヘッダーの確認用。IP とトークンは記録しない）
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    let res: Response;
    try {
      res = await route(request, env, url, ctx);
    } catch (e: any) {
      res = json({ error: "internal error" }, 500);
      logEvent({ event: "exception", message: String(e?.message ?? e).slice(0, 300) });
    }
    const h = request.headers;
    logEvent({
      event: "http",
      method: request.method,
      path: maskPath(url.pathname),
      endpoint: mcpEndpoint(url.pathname, env) ?? undefined,
      query: url.search ? decodeURIComponent(url.search).slice(0, 120) : undefined,
      status: res.status,
      resType: res.headers.get("Content-Type"),
      ua: (h.get("User-Agent") ?? "").slice(0, 160),
      accept: h.get("Accept") ?? undefined,
      reqType: h.get("Content-Type") ?? undefined,
      mcpVersion: h.get("Mcp-Protocol-Version") ?? undefined,
      country: (request as any).cf?.country,
      asn: (request as any).cf?.asOrganization,
    });
    return res;
  },
};

async function route(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/" || url.pathname === "/health") return json({ ok: true });
    if (url.pathname === "/licenses/nihongo.txt")
      return new Response(`nihongo (${NIHONGO_SOURCE})\n\n${NIHONGO_LICENSE}`, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    // LINE ボットの Webhook（署名検証は src/line.ts）
    if (isLineWebhookPath(url.pathname)) return handleLineWebhook(request, env, ctx);
    // 楽天画像のキャッシュプロキシ（src/img-proxy.ts）
    if (isImageProxyPath(url.pathname)) return handleImageProxy(request, url, ctx);
    if (!PUBLIC_REST_ENABLED && PUBLIC_REST_PATH.test(url.pathname)) return json({ error: "not found" }, 404);
    const routed = handleOnboardingRoutes(request, env, url);
    if (routed) return routed;

    // Web閲覧スキル版（/agent/search, /agent/item はレート制限 + ログ対象）
    const ua0 = request.headers.get("User-Agent") ?? "";
    if (request.method === "GET" && (url.pathname.startsWith("/agent/search") || url.pathname.startsWith("/agent/item/") || url.pathname.startsWith("/api/"))) {
      if (env.RATE_LIMITER) {
        const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const { success } = await env.RATE_LIMITER.limit({ key: ip });
        if (!success)
          return new Response("リクエストが多すぎます。1分ほど待ってから再試行してください。", { status: 429, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      logEvent({ event: `GET ${url.pathname}`, q: url.searchParams.get("q") ?? undefined, ua: ua0.slice(0, 120) });
    } else if (request.method === "GET" && url.pathname.toLowerCase() === "/agent/skill.md") {
      logEvent({ event: "GET /agent/SKILL.md", ua: ua0.slice(0, 120) });
    }
    // 公開 REST（無料ユーザー向け。MCP と同じ共通検索。公開商品のみ・最大4件・offset で続き）
    if (request.method === "GET" && url.pathname === "/api/search") {
      const q = (url.searchParams.get("q") ?? url.searchParams.get("keyword") ?? "").trim();
      if (!q) return json({ error: "q（検索キーワード）を指定してください。例: /api/search?q=チュール" }, 400);
      try {
        const r = await searchProducts(env, { keyword: q, offset: url.searchParams.get("offset") ?? undefined });
        return json({ keyword: r.keyword, total: r.total, offset: r.offset, shown: r.shown, nextOffset: r.nextOffset, items: r.items.map(publicItem) });
      } catch (e: any) {
        return json({ error: `検索できませんでした: ${e?.message ?? e}` }, 502);
      }
    }
    const apiItem = url.pathname.match(/^\/api\/item\/([^/]+)\/?$/);
    if (request.method === "GET" && apiItem) {
      try {
        return json({ item: publicItem(await getProduct(env, decodeURIComponent(apiItem[1]))) });
      } catch (e: any) {
        return json({ error: String(e?.message ?? e) }, 404);
      }
    }

    const skill = await handleSkillRoutes(request, url, {
      search: (a) => pageSearch(env, a),
      item: (a) => pageItem(env, a),
      shop: env.SHOP_URL,
    });
    if (skill) return skill;
    const isMcpPath = url.pathname.startsWith("/mcp") || mcpEndpoint(url.pathname, env) !== null;
    if (!isMcpPath) return json({ error: "not found" }, 404);
    if (!authorized(url, env)) return json({ error: "unauthorized" }, 401);

    // レート制限（IP 単位）
    if (env.RATE_LIMITER) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return json(rpcError(null, -32000, "リクエストが多すぎます。1分ほど待ってから再試行してください。"), 429);
    }

    // ステートレス運用: サーバー→クライアントの SSE ストリームは提供しない（仕様どおり GET は 405）
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { ...CORS, Allow: "POST, OPTIONS" } });

    let body: any;
    try {
      body = await request.json();
    } catch {
      return json(rpcError(null, -32700, "Parse error"), 400);
    }

    const ua = request.headers.get("User-Agent") ?? "";
    const endpoint = mcpEndpoint(url.pathname, env); // main（本番）/ test（検証用・ウィジェット有効）
    // Accept が SSE のみなら SSE 形式で返す（通常は application/json で返す）
    const accept = request.headers.get("Accept") ?? "";
    const wantsSse = accept.includes("text/event-stream") && !accept.includes("application/json") && !accept.includes("*/*");
    const reply = (payload: unknown) =>
      wantsSse
        ? new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...CORS } })
        : json(payload);

    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((r) => handleRpc(env, r, ua, endpoint)))).filter(Boolean);
      return out.length ? reply(out) : new Response(null, { status: 202, headers: CORS });
    }
    const out = await handleRpc(env, body, ua, endpoint);
    return out ? reply(out) : new Response(null, { status: 202, headers: CORS });
  }
}
