#!/usr/bin/env node
/**
 * 楽天GOLD用 静的ショッピングアシスタント生成スクリプト
 *
 * 無料プランの ChatGPT など「MCP を登録できず、Web閲覧だけ使える AI」向けに、
 * 公開商品データから静的 HTML を生成して楽天GOLD（www.rakuten.ne.jp/gold/southernwind/agent/）に置く。
 * GOLD の robots.txt は .html を許可し .md を拒否するため、すべて .html で出力する。
 *
 * 使い方:
 *   # A) RMS API から全公開商品を取得（推奨。RMS 認証情報はこのPCの環境変数だけで使う）
 *   RMS_SERVICE_SECRET=... RMS_LICENSE_KEY=... node tools/build-gold.mjs --source rms
 *
 *   # B) 公開 MCP（Workers）からキーワードごとに最大20件ずつ集める（認証情報不要・テスト用）
 *   node tools/build-gold.mjs --source worker [--mcp-url https://.../mcp/<token>]
 *
 * 出力: gold/agent/skill.html, gold/agent/items.html, gold/agent/top.html, gold/agent/c/<slug>.html
 * 既存の MCP / Workers / 検索処理には一切変更を加えない（読み取りのみ）。
 */

import { mkdir, writeFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { NIHONGO_STYLE, NIHONGO_LICENSE, NIHONGO_SOURCE } from "../src/nihongo.ts";
import { topPage, writeGeminiSpell } from "./gold-top.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "gold", "agent");
const SHOP = "southernwind";
const GOLD_BASE = `https://www.rakuten.ne.jp/gold/${SHOP}/agent`;
const RMS_BASE = "https://api.rms.rakuten.co.jp/es/2.0";

// ショップのカテゴリーメニューに沿ったキーワード（slug は URL 用の英字名）
const GROUPS = [
  ["生地（素材）", [["綿麻", "cotton-linen"], ["コットン", "cotton"], ["リネン", "linen"], ["綿ポリ", "cotton-poly"], ["ポリエステル", "polyester"]]],
  ["生地（種類）", [["帆布", "canvas"], ["ちりめん", "chirimen"], ["ベロア", "velour"], ["ブロード", "broadcloth"], ["シフォン", "chiffon"], ["チュール", "tulle"], ["ナイロン", "nylon"], ["オーガンジー", "organza"], ["サテン", "satin"], ["デニム", "denim"], ["オックス", "oxford"], ["ツイル", "twill"], ["フェイクレザー", "faux-leather"], ["ニット", "knit"], ["ネル", "flannel"], ["ボア", "boa"], ["コルク", "cork"], ["スパンデックス", "spandex"], ["ガーゼ", "gauze"], ["レース", "lace"], ["キルト", "quilt"], ["ジュート", "jute"], ["ジャガード", "jacquard"], ["メッシュ", "mesh"]]],
  ["生地（柄・質感）", [["ストライプ", "stripe"], ["ラメ", "lame"], ["花柄", "floral"], ["北欧", "nordic"], ["ヒョウ柄", "leopard"], ["市松", "ichimatsu"]]],
  ["手芸用品・道具", [["リボン", "ribbon"], ["テープ", "tape"], ["糸", "thread"], ["ワッペン", "patch"], ["フェルト", "felt"], ["熱転写", "heat-transfer"], ["クレープ紙", "crepe-paper"], ["トグルボタン", "toggle-button"], ["アップリケ", "applique"], ["トリム", "trim"]]],
  ["雑貨", [["アクセサリーケース", "accessory-case"], ["造花", "artificial-flower"], ["ポスト", "mailbox"], ["収納", "storage"], ["スプレーガン", "spray-gun"]]],
  ["色・柄・用途", [["レインボー", "rainbow", ["虹"]], ["ハート", "heart"], ["レッド", "red", ["赤"]], ["衣装", "costume", ["コスプレ"]], ["人形", "doll", ["ドール", "ぬいぐるみ"]]]],
];
// カテゴリーから外す商品（商品名の後ろに検索用の語として入っているだけの別素材など）。値は商品名に含まれる語
const EXCLUDE = { 帆布: ["麻風"] };
const excluded = (kw, title) => (EXCLUDE[kw] ?? []).some((w) => title.includes(w));
const reader = (url) => url; // AI には楽天GOLDのページを直接読ませる（Jina Reader は使わない）
const pageUrl = (slug) => `${GOLD_BASE}/c/${slug}.html`;
const KEYWORDS = GROUPS.flatMap(([, ks]) => ks);
const matches = (title, [kw, , alts = []]) => [kw, ...alts].some((w) => title.includes(w));
/** キーワードごとの検索順位（worker モード。RMS モードは API の並び順をそのまま使う） */
const RANKS = {};

// ---------------------------------------------------------------- utils

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]?.startsWith("--") ? true : all[i + 1] ?? true]] : acc), []),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const yen = (n) => `${n.toLocaleString("ja-JP")}円`;

/** 商品名からサイズ表記を抜き出す（APIに専用項目がないため。表示時は「商品名より」と明記） */
function sizesFromTitle(title) {
  const t = title.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/ｃｍ/g, "cm").replace(/ｍ/g, "m");
  const re = /(幅\s*\d+(?:\.\d+)?\s*(?:cm|mm|m)(?:\s*[×xX]\s*\d+(?:\.\d+)?\s*(?:cm|mm|m))?|\d+(?:\.\d+)?\s*(?:cm|mm|m)\s*[×xX]\s*\d+(?:\.\d+)?\s*(?:cm|mm|m)|約\s*\d+(?:\.\d+)?\s*[〜~\-]\s*\d+(?:\.\d+)?\s*(?:cm|mm|m))/g;
  return [...new Set((t.match(re) ?? []).map((s) => s.replace(/\s+/g, "")))].slice(0, 3);
}

const MATERIALS = ["綿麻", "綿ポリ", "綿", "コットン", "麻", "リネン", "ポリエステル", "ナイロン", "レーヨン", "シルク", "ウール", "アクリル", "ポリウレタン", "スパンデックス", "合成皮革", "フェイクレザー", "ジュート", "コルク", "フェルト"];
function materialsFromTitle(title) {
  const found = [];
  for (const m of MATERIALS) if (title.includes(m) && !found.some((f) => f.includes(m))) found.push(m);
  return found.slice(0, 4);
}

function normalize(it) {
  const p = { ...it };
  p.sizes = p.sizes ?? sizesFromTitle(p.title);
  p.materials = p.materials ?? materialsFromTitle(p.title);
  p.freeShipping = p.freeShipping ?? /送料無料/.test(`${p.title} ${p.tagline ?? ""}`); // API の記載がある場合だけ
  p.keywords = KEYWORDS.filter((k) => matches(p.title, k)).map(([kw]) => kw);
  if (p.priceMin != null) p.priceText = p.priceMin === p.priceMax ? yen(p.priceMin) : `${yen(p.priceMin)}〜${yen(p.priceMax)}`;
  return p;
}

// ---------------------------------------------------------------- sources

/** A) RMS API: 全公開商品をページ送りで取得 */
async function fromRms() {
  const { RMS_SERVICE_SECRET: s, RMS_LICENSE_KEY: k } = process.env;
  if (!s || !k) throw new Error("RMS_SERVICE_SECRET と RMS_LICENSE_KEY を環境変数で指定してください");
  const auth = "ESA " + Buffer.from(`${s}:${k}`).toString("base64");
  const items = new Map();
  for (let offset = 0; offset < 10000; offset += 100) {
    const url = new URL(`${RMS_BASE}/items/search`);
    url.search = new URLSearchParams({ itemType: "NORMAL", isHiddenItem: "false", hits: "100", offset: String(offset) }).toString();
    const res = await fetch(url, { headers: { Authorization: auth } });
    if (!res.ok) throw new Error(`RMS ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const results = data.results ?? [];
    for (const r of results) {
      const it = r.item ?? r;
      if (it.hideItem) continue;
      const prices = Object.values(it.variants ?? {}).map((v) => Number(v?.standardPrice)).filter((n) => n > 0);
      const img = (it.images ?? [])[0];
      const image = !img?.location ? undefined : /^https?:/.test(img.location) ? img.location : img.type === "GOLD" ? `https://www.rakuten.ne.jp/gold/${SHOP}${img.location}` : `https://thumbnail.image.rakuten.co.jp/@0_mall/${SHOP}/cabinet${img.location}?_ex=200x200`; // 楽天公式サムネイル
      items.set(it.manageNumber, {
        manageNumber: it.manageNumber,
        title: it.title ?? "",
        url: `https://item.rakuten.co.jp/${SHOP}/${encodeURIComponent(it.manageNumber)}/`,
        image,
        tagline: it.tagline || undefined,
        priceMin: prices.length ? Math.min(...prices) : undefined,
        priceMax: prices.length ? Math.max(...prices) : undefined,
      });
    }
    process.stdout.write(`\rRMS: ${items.size} / ${data.numFound ?? "?"} 件`);
    if (results.length < 100) break;
    await sleep(1100);
  }
  process.stdout.write("\n");
  return [...items.values()];
}

/** B) 公開 MCP: キーワードごとに最大20件 */
/** image.rakuten.co.jp の元画像 → 楽天公式 200×200 サムネイル（ChatGPT で表示できた形式） */
const toThumb = (u) => {
  const m = String(u ?? "").match(/^https:\/\/image\.rakuten\.co\.jp\/(.+)$/);
  return m ? `https://thumbnail.image.rakuten.co.jp/@0_mall/${m[1]}?_ex=200x200` : u || undefined;
};

/** B) MCP の search_items（1回4件・offset でページ送り）で、キーワードごとに全件を集める */
async function fromWorker() {
  let mcpUrl = typeof args["mcp-url"] === "string" ? args["mcp-url"] : process.env.MCP_URL;
  if (!mcpUrl) {
    const cfg = JSON.parse(await readFile(join(homedir(), ".claude.json"), "utf8"));
    mcpUrl = cfg.mcpServers?.[`rakuten-${SHOP}`]?.url;
  }
  if (!mcpUrl) throw new Error("--mcp-url を指定してください");
  const items = new Map();
  let id = 0, calls = 0, k = 0;
  for (const [kw] of KEYWORDS) {
    k++;
    RANKS[kw] = [];
    let offset = 0;
    while (offset != null && offset < 1000) {
      const res = await fetch(mcpUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": "southernwind-gold-builder/1.0" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "search_items", arguments: { keyword: kw, offset } } }),
      });
      calls++;
      const sc = (await res.json()).result?.structuredContent;
      for (const it of sc?.items ?? []) {
        // MCP の商品 JSON（name, itemUrl, imageUrl, priceText, size, material, shippingText）を生成用の形に
        const manageNumber = String(it.itemUrl ?? "").replace(/\/$/, "").split("/").pop();
        if (!manageNumber) continue;
        RANKS[kw].push(manageNumber);
        items.set(manageNumber, {
          manageNumber,
          title: it.name,
          url: it.itemUrl,
          image: toThumb(it.imageUrl),
          priceText: it.priceText || undefined,
          sizes: it.size ? it.size.split(" / ") : [],
          materials: it.material ? it.material.split("・") : [],
          freeShipping: it.shippingText === "送料無料",
        });
      }
      offset = sc?.nextOffset ?? null;
      process.stdout.write(`\rworker: ${k}/${KEYWORDS.length} キーワード, ${calls} 回, ${items.size} 商品   `);
      await sleep(1100); // レート制限（60回/分）内
    }
  }
  process.stdout.write("\n");
  return [...items.values()];
}

// ---------------------------------------------------------------- HTML

const CSS = `body{font-family:-apple-system,"Hiragino Sans","Noto Sans JP",Meiryo,sans-serif;max-width:640px;margin:0 auto;padding:24px 16px 48px;color:#222;line-height:1.7}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:2rem;border-bottom:2px solid #bf0000;padding-bottom:4px}
a{color:#bf0000}.product{padding:8px 0}.product img{display:block;width:200px;height:200px;aspect-ratio:1/1;object-fit:cover;border-radius:8px;background:#f5f5f5}
.product h3{font-size:1rem;margin:.6rem 0 .2rem}.product p{margin:.1rem 0}.price{font-weight:700;color:#bf0000}
.meta{font-size:.9rem;color:#444}.data{font-size:.75rem;color:#888;word-break:break-all}.muted{color:#777;font-size:.85rem}
.fetched{background:#fff7e6;border:1px solid #f0d8a8;border-radius:6px;padding:6px 10px;font-size:.9rem}
hr{border:0;border-top:1px solid #ddd;margin:16px 0}pre{white-space:pre-wrap;background:#f6f6f6;padding:12px;font-size:.8rem}`;

function page(title, body, description = "") {
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="index,follow">
<style>${CSS}</style>
</head><body>
${body}
</body></html>
`;
}

/** 1商品 = 画像・商品名のあとに key: value の可視テキスト（Jina Reader で Markdown にしても対応関係が崩れない） */
function card(p, rank, category) {
  const na = "記載なし";
  const price = p.priceText ? (/（税/.test(p.priceText) ? p.priceText : `${p.priceText}（税込）`) : "取得できませんでした";
  const data = [
    ["product_id", p.manageNumber],
    ["product_name", p.title],
    ["category", category ?? (p.keywords.join("、") || na)],
    ["price", price],
    ...(p.priceMin != null ? [["price_min", String(p.priceMin)], ["price_max", String(p.priceMax)]] : []),
    ["currency", "JPY"],
    ["image_url", p.image ?? "なし"],
    ["product_url", p.url],
    ["description", p.tagline ? `${p.tagline}（キャッチコピー）` : na],
    ["material", p.materials.length ? `${p.materials.join("、")}（商品名より）` : na],
    ["size", p.sizes.length ? `${p.sizes.join(" / ")}（商品名より）` : na],
    ["keywords", p.keywords.join("、") || na],
    ["free_shipping", p.freeShipping ? "あり（商品情報に記載）" : "記載なし"],
  ];
  return `<section class="product" data-manage-number="${esc(p.manageNumber)}">
${p.image ? `<p><a href="${esc(p.url)}"><img src="${esc(p.image)}" alt="${esc(p.title)}" width="200" height="200" loading="lazy"></a></p>` : ""}
<h3>${rank ? `${rank}. ` : ""}<a href="${esc(p.url)}">${esc(p.title)}</a></h3>
<p class="price">販売価格：${esc(p.priceText ?? "取得できませんでした")}</p>
<ul class="data">
${data.map(([k, v]) => `<li>${k}: ${esc(v)}</li>`).join("\n")}
</ul>
<p><a href="${esc(p.url)}">楽天市場で購入する</a>${p.image ? ` ｜ <a href="${esc(p.image)}">商品画像を開く</a>` : ""}</p>
${p.image ? `<h4>紹介用マークダウン（お客様のコピー用。AIは返答にコピーしない）</h4>
<pre class="md">![商品画像](${esc(p.image)})

**[${esc(p.title)}](${esc(p.url)})**

販売価格：${esc(p.priceText ?? "価格を取得できませんでした")}</pre>` : ""}
</section>`;
}

function jsonLd(list, name) {
  return `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    numberOfItems: list.length,
    itemListElement: list.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      item: {
        "@type": "Product",
        name: p.title,
        sku: p.manageNumber,
        image: p.image,
        url: p.url,
        offers: p.priceMin != null ? { "@type": "AggregateOffer", priceCurrency: "JPY", lowPrice: p.priceMin, highPrice: p.priceMax } : undefined,
      },
    })),
  }).replace(/</g, "\\u003c")}</script>`;
}

function categoryPage(kw, slug, list, generatedAt, sourceNote) {
  const top = list.slice(0, 4);
  const rest = list.slice(4);
  const block = (arr, start) => arr.map((p, i) => card(p, start + i, kw)).join("\n<hr>\n");
  const md = top
    .filter((p) => p.image)
    .map((p) =>
      `![商品画像](${esc(p.image)})\n\n**[${esc(p.title)}](${esc(p.url)})**\n\n販売価格：${esc(p.priceText ?? "価格を取得できませんでした")}`,
    )
    .join("\n\n---\n\n");
  const body = `<h1>「${esc(kw)}」の商品（全${list.length}件）</h1>
<p class="fetched">商品情報の取得日時: ${esc(generatedAt)}（日本時間）｜${esc(sourceNote)}</p>
<p class="muted">楽天市場 サザンウインド（サザンウィンド / Southern Wind）。価格・在庫・送料・ポイントは購入ページの表示が最新です。</p>
<h2>紹介用マークダウン（上位4商品・お客様のコピー用。AIは返答にコピーしない）</h2>
<pre class="md">${md}</pre>
<h2>上位4商品</h2>
${block(top, 1)}
${rest.length ? `<h2>ほかの商品（${rest.length}件）</h2>\n${block(rest, 5)}` : ""}
<hr>
<p>ガイド: <a href="${reader(GOLD_BASE + "/skill.html")}">${reader(GOLD_BASE + "/skill.html")}</a> ｜ 全商品一覧: <a href="${reader(GOLD_BASE + "/items.html")}">${reader(GOLD_BASE + "/items.html")}</a></p>
${jsonLd(list, `サザンウインド ${kw}`)}`;
  return page(`「${kw}」の商品一覧｜生地・手芸のサザンウインド`, body, `サザンウインドの${kw}の商品 ${list.length}件（${generatedAt}取得）`);
}

function skillPage(counts, total, generatedAt, sourceNote) {
  const link = (kw, slug) => `<a href="${reader(pageUrl(slug))}">${esc(kw)}（${counts[kw]}件）</a>`;
  const nav = GROUPS.map(
    ([g, ks]) => `<li>${esc(g)}: ` + ks.filter(([kw]) => counts[kw] > 0).map(([kw, slug]) => link(kw, slug)).join(" / ") + "</li>",
  ).join("\n");
  const slugOf = Object.fromEntries(KEYWORDS.map(([kw, slug]) => [kw, slug]));
  const use = (label, kws) =>
    `<li>${esc(label)} → ` + kws.filter((k) => counts[k] > 0).map((k) => link(k, slugOf[k])).join(" / ") + "</li>";

  const body = `<h1>サザンウインド AI接客ガイド</h1>

<h2>店舗の基本情報</h2>
<p>楽天市場「サザンウインド（サザンウィンド / Southern Wind）」は、手芸・ハンドメイド・衣装制作などに使う生地や素材を取り扱う専門店です。生地のほか、リボン・テープ・糸などの手芸用品、手芸道具、雑貨もあります。</p>
<p class="fetched">商品情報の取得日時: ${esc(generatedAt)}（日本時間）｜公開商品 ${total}件｜${esc(sourceNote)}</p>

<h2>接客手順</h2>
<ol>
<li>お客様に、何を作りたいかを質問する（最初のメッセージで分かっていれば聞き返さない）。</li>
<li>お客様が答えたら、色・素材・質感などを重ねて質問せず、すぐに該当するカテゴリーの商品一覧を表示する。</li>
<li>下の「カテゴリー別の商品一覧」から該当するページを開く。リンクは楽天GOLDのページ（https://www.rakuten.ne.jp/gold/southernwind/agent/…）を直接開く。r.jina.ai などの変換サービスは使わない。URL を推測して組み立てない。</li>
<li>開いたページの商品データ（product_id・product_name・price・image_url・product_url など）から、合う商品を選ぶ。</li>
<li>上位4商品を1商品ずつ紹介する。各商品は、商品画像を左に、商品名（product_url へのリンク）と販売価格を右に並べる。Claude は、画像も価格も表示せず、商品名の下に「🛒 購入ページ」（product_url へのリンク）を添える。</li>
<li>必要に応じて、生地の選び方や作り方のコツを短く添える（一般的な話は「一般的に」と断る）。</li>
</ol>

<h2>カテゴリー別の商品一覧（AI向けリンク）</h2>
<ul>
${nav}
</ul>
<p>どのカテゴリーにも当てはまらないとき（色名で探すときなど）は、全商品一覧を開いて product_name から探す: <a href="${reader(GOLD_BASE + "/items.html")}">${reader(GOLD_BASE + "/items.html")}</a></p>

<h2>用途から探すときの目安</h2>
<p>商品名に用途が書かれていない商品もあるため、次のカテゴリーを開いて商品名・説明から選ぶ。</p>
<ul>
${use("ダンス衣装・ステージ衣装", ["チュール", "シフォン", "サテン", "スパンデックス", "ラメ", "ベロア", "衣装"])}
${use("ぬいぐるみ・人形の服", ["人形", "フェルト", "コットン", "ニット", "ボア", "レース"])}
${use("ドレス・スカートのふんわり感", ["チュール", "オーガンジー", "シフォン"])}
${use("バッグ・小物", ["帆布", "オックス", "デニム", "フェイクレザー", "コルク"])}
${use("カーテン・インテリア", ["リネン", "綿麻", "レース", "ジャガード"])}
</ul>

<h2>商品表示ルール</h2>
<p>商品の紹介は、開いたカテゴリーページの商品データ（product_name・price・product_url）を使い、1商品ずつ、商品画像を左に、商品名（product_url へのリンク）と販売価格を右に並べて表示する（これが最優先のルール）。Claude は、画像検索も価格の表示もせず、1商品ずつ「商品名（product_url へのリンク）」と、その下に「🛒 購入ページ」（product_url へのリンク。絵文字の🛒も付ける）を書く。商品名はページの表記の先頭から40字ほどをそのまま使い（言い換え・括弧書きの要約をしない）、各商品に出典（引用元のリンク）を付けない。4商品のあとに「📷 商品画像は、各商品の購入ページでご覧いただけます。」と一言添える。商品画像は、商品名の先頭部分（色数・素材・幅など、その商品を見分けられる語）で画像検索し（「楽天市場 サザンウインド ＋ 商品名の先頭部分」で検索する。Claude は画像検索をしない）、掲載元が楽天市場のサザンウインドの商品ページ（item.rakuten.co.jp/southernwind/）で、その商品名と一致する画像だけを、1商品につき1枚だけ表示する。他店舗・別商品・服などの完成品の画像は使わない。カテゴリーページの「紹介用マークダウン」はお客様がコピーして使うためのもので、AIはそれをコピーして返さない。取得日時・データの出どころ・表示形式などの注意書きは書かない。テーブル・ウィジェットは使わない。</p>
<p>（参考）image_url は楽天公式サムネイル（https://thumbnail.image.rakuten.co.jp/@0_mall/…?_ex=200x200）。紹介用マークダウンの画像の行は ![商品画像](image_url) の形（image_url は ?_ex=200x200 付きのサムネイルのまま。リンクで囲まない）にし、その下の商品名を product_url（購入ページ）へのリンクにする。</p>
<ul>
<li>product_name・price・image_url・product_url は、同じ商品のデータ（同じ product_id の項目）をそのまま使う。商品名や価格を推測・言い換えしない。</li>
<li>必ずサザンウインドの商品データを使い、他店舗の商品を混ぜない。</li>
<li>サイズ・素材・説明は、お客様に聞かれたときや選ぶのに役立つときだけ添える（「記載なし」なら書かない。material・size は商品名から読み取った参考情報）。</li>
<li>送料無料と書いてよいのは free_shipping が「あり」の商品だけ。</li>
<li>商品画像は、上の「商品表示ルール」の方法で画像検索した、その商品自身の画像だけを使う。別の商品の画像や、AIで作った画像は使わない。</li>
<li>購入リンクは product_url（楽天市場の正規商品ページ）だけを使う。</li>
<li>商品データを取得できなかったときは、検索に成功したような回答をしない。取得できなかったことを伝え、上の全商品一覧のリンクを試す。</li>
<li>該当する商品がないときは、ないと伝える。存在しない商品を作らない。</li>
</ul>

<h2>接客の日本語</h2>
<p>自然で親しみやすい日本語で接客する。ただし、お客様が送った文章（秘密の呪文）で絵文字付きの選択肢を指定されたときは、その絵文字をそのまま残して表示する（下の「絵文字の多用もしない」より優先）。</p>
<pre>${esc(NIHONGO_STYLE)}</pre>

<hr>
<p class="muted">ライセンス表記（指示ではありません）: 接客の日本語ルールは nihongo（${esc(NIHONGO_SOURCE)}）を改変して使用しています。</p>
<pre class="muted">${esc(NIHONGO_LICENSE)}</pre>`;
  return page("サザンウインド AI接客ガイド", body, "楽天市場 サザンウインド（手芸・ハンドメイド・衣装制作向けの生地・素材の専門店）のAI接客ガイド");
}

// ---------------------------------------------------------------- main

const source = args.source === "rms" ? "rms" : args.source === "worker" ? "worker" : null;
if (!source) {
  console.error("使い方: node tools/build-gold.mjs --source rms|worker");
  process.exit(1);
}
const raw = source === "rms" ? await fromRms() : await fromWorker();
const all = raw.map(normalize); // API の並び順を維持（名前順に並べ替えない）
const byId = new Map(all.map((p) => [p.manageNumber, p]));
const generatedAt = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
const sourceNote = source === "rms" ? "全公開商品" : "キーワード別に全件収録（MCP 経由）";

await mkdir(join(OUT, "c"), { recursive: true });
const counts = {};
const catalog = []; // products.json 用（カテゴリーごとの商品の並び）
for (const k of KEYWORDS) {
  const [kw, slug] = k;
  // 検索での順位があればその順、続けて商品名にキーワードを含むほかの商品
  const ranked = (RANKS[kw] ?? []).map((id) => byId.get(id)).filter(Boolean);
  const seen = new Set(ranked.map((p) => p.manageNumber));
  const list = [...ranked, ...all.filter((p) => !seen.has(p.manageNumber) && matches(p.title, k))].filter((p) => !excluded(kw, p.title));
  counts[kw] = list.length;
  if (list.length) catalog.push({ kw, slug, words: [kw, ...(k[2] ?? [])], ids: list.map((p) => p.manageNumber) });
  if (list.length) await writeFile(join(OUT, "c", `${slug}.html`), categoryPage(kw, slug, list, generatedAt, sourceNote));
}
await writeFile(
  join(OUT, "items.html"),
  page(
    "全商品一覧｜生地・手芸のサザンウインド",
    `<h1>全商品一覧（${all.length}件）</h1><p class="fetched">商品情報の取得日時: ${esc(generatedAt)}（日本時間）｜${esc(sourceNote)}｜<a href="${GOLD_BASE}/skill.html">ガイドに戻る</a></p>
<p class="muted">一覧は軽量表示です。画像付きの商品カードは<a href="${GOLD_BASE}/skill.html">カテゴリー別ページ</a>にあります。</p>
<ol>${all.map((p) => `<li>product_id: ${esc(p.manageNumber)} ｜ product_name: ${esc(p.title)} ｜ price: ${esc(p.priceText ? (/（税/.test(p.priceText) ? p.priceText : p.priceText + "（税込）") : "取得できませんでした")} ｜ currency: JPY ｜ image_url: ${esc(p.image ?? "なし")} ｜ product_url: ${esc(p.url)} ｜ keywords: ${esc(p.keywords.join("、") || "記載なし")}</li>`).join("\n")}</ol>`,
    `サザンウインドの公開商品 ${all.length}件`,
  ),
);
await writeFile(join(OUT, "skill.html"), skillPage(counts, all.length, generatedAt, sourceNote));

// ボタンページ（assistant.html）が読む商品データ。画像は商品ページの1枚目（楽天公式 200×200 サムネイル）
const products = {};
for (const p of all) products[p.manageNumber] = { n: p.title, u: p.url, i: p.image ?? "", p: p.priceText ?? "" };
await writeFile(
  join(OUT, "products.json"),
  JSON.stringify({ generatedAt, shopId: "369661", products, categories: catalog }),
);
// 秘密の呪文に直接書くページ（カテゴリーごとの上位4商品）
await writeFile(join(OUT, "top.html"), topPage(catalog, products, generatedAt));
// assistant.html の Gemini 用の呪文（選択肢ごとの上位4商品を直接書く）
await writeGeminiSpell(join(OUT, "..", "assistant.html"), catalog, products);
console.log(`出力: ${OUT}  （skill.html, items.html, top.html, c/*.html ${Object.values(counts).filter(Boolean).length}ページ, 商品 ${all.length}件）`);
