/**
 * LINE Messaging API: chat.html と同じ AI チャットを LINE 上で実現する（+ 商品検索ツール）。
 *
 * - エンドポイント: POST /webhook（LINE プラットフォームからの Webhook。署名検証あり）
 * - 会話履歴は KV にユーザーごとに保存（24時間で失効・最新 N 発言のみ。chat.html の history 配列相当）
 * - 「新規チャット」で履歴・検索続行情報を消去（chat.html の「新規チャット」ボタン相当）
 * - 商品探しの依頼には AI が tool call で search_items（RMS 検索・最大4往復）を使い、
 *   検索結果は Flex Message の商品カード（カルーセル）で返す（src/flex.ts）
 * - 直近の検索（keyword / nextOffset）も KV に保存し、次のターンのシステムプロンプトに添える
 *   （「もっと見せて」で offset 続き検索できるように）
 * - 「カテゴリーを教えて」とカテゴリー用 postback は AI を通さず、RMS の大分類→中分類→小分類を
 *   Quick Reply で一段ずつ表示。末端は公開商品4件を左画像・右リンク付き商品名の Flex で返す
 *   （src/line-categories.ts / src/rms-categories.ts / src/flex.ts）
 * - 回答生成中はローディングアニメーションを表示（ボットがメッセージを送るか指定秒数で消える）
 * - モデル・システムプロンプトは wrangler.toml の [vars]（AI_MODEL / LINE_SYSTEM_PROMPT）
 * - AI の送信先は OpenAI 互換 API（AI_API_BASE。既定はさくらのAI Engine。AI_API_KEY は Secret）
 * - API キー等は Secret（LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN / AI_API_KEY）
 *
 * ※ ログにはメッセージ本文・ユーザーID を書かない（index.ts の logEvent の方針に合わせる）
 */

import { mcpItem, searchCategoryProducts, searchProducts, type Env, type SearchResult } from "./index";
import { imageProxyUrl } from "./img-proxy";
import { categoryProductList, productCarousel, type ProductCard } from "./flex";
import {
  isRmsCategoryRequest,
  parseRmsCategoryPostback,
  rmsCategoryMessage,
  rmsCategoryProductsMessage,
  type QuickReply,
  type RmsCategoryTarget,
} from "./line-categories";
import { fetchRmsCategoryTree, findRmsCategory, rmsCategoryPageUrl, visibleRmsCategories, type RmsCategory } from "./rms-categories";

const LINE_API_BASE = "https://api.line.me/v2/bot";
// OpenAI 互換のチャット補完 API。既定はさくらのAI Engine（OpenRouter なら https://openrouter.ai/api/v1）
const DEFAULT_AI_BASE = "https://api.ai.sakura.ad.jp/v1";
const DEFAULT_AI_MODEL = "gpt-oss-120b";
// reasoning 対応モデルは思考トークンも max_tokens に含まれるため、さくらのAI Engine のガイド（4,096 以上）に従う
const AI_MAX_TOKENS = 4096;
const MAX_TOOL_ROUNDS = 4; // tool call → 実行 → 再生成 の往復上限（暴走止め）

const MAX_HISTORY_MESSAGES = 20; // 保持する発言数（user + assistant の合計。古いものから捨てる）
const HISTORY_TTL_SECONDS = 60 * 60 * 24; // 24時間触らない履歴は消す（= 実質的に新規チャット）
const MAX_REPLY_MESSAGES = 5; // reply/push の1回あたりのメッセージ上限
const MAX_TEXT_CHARS = 4500; // LINE のテキスト上限は5000文字。分割用に余裕をもつ
const LOADING_SECONDS = 60; // ローディングアニメーションの表示秒数（5〜60。商品検索 + tool 往復を見込む）

type ChatRole = "user" | "assistant";
interface ChatMessage {
  role: ChatRole;
  content: string;
}

interface LineWebhookEvent {
  type: string;
  replyToken?: string;
  source?: { userId?: string; type: string };
  message?: { type: string; text?: string };
  postback?: { data?: string };
}

interface LineTextMessage {
  type: "text";
  text: string;
  quickReply?: QuickReply;
}

type LineOutMessage = LineTextMessage | FlexMessageOut;

interface FlexMessageOut {
  type: "flex";
  altText: string;
  contents: object;
  quickReply?: QuickReply;
}

const RESET_QUICK_REPLY: QuickReply = {
  items: [{ type: "action", action: { type: "message", label: "新規チャット", text: "新規チャット" } }],
};

// ---------------------------------------------------------------- 商品検索ツール（AI に渡す定義）

const SEARCH_ITEMS_TOOL = {
  type: "function",
  function: {
    name: "search_items",
    description:
      "楽天市場「サザンウインド」店（生地・手芸用品・手芸道具・雑貨の専門店）の公開商品を検索します。" +
      "商品を探している・おすすめを聞かれた・価格を知りたい・商品を見せるときは必ずこのツールを使います。" +
      "keyword は商品名に含まれる短い日本語（例: チュール、帆布、リネン、サテン、リボン）。0件なら言い換えて再検索する（麻→リネン、綿→コットン、布→生地）。" +
      "色・柄などの修飾語と商品種別を含む依頼（例: レインボーチュール）は、修飾語を keyword に、商品種別を product_type に分けて入れる。1回に最大4件。",
    parameters: {
      type: "object",
      properties: {
        keyword: {
          type: "string",
          description: "修飾語（色・柄・質感）と商品種別をスペース区切りで全部入れる。例: 「レインボー チュール」「花柄 チュール」「チュール」",
        },
        product_type: {
          type: "string",
          description: "商品種別（例: チュール、サテン、帆布、リボン）。依頼に商品種別があれば必ず入れる",
        },
        offset: {
          type: "integer",
          description: "「もっと見せて」と言われたときだけ指定する（直近の検索情報の nextOffset）。初回は省略",
        },
      },
      required: ["keyword"],
      additionalProperties: false,
    },
  },
};

/** システムプロンプトに追加する、LINE での商品表示ルール */
const LINE_TOOL_NOTE = `【商品検索ツール（search_items）の使い方】
- 商品を探している・おすすめを聞かれたときは search_items を呼ぶ。返ってきた JSON の items の商品だけを紹介する（JSON にない商品・価格・在庫を作らない）。
- search_items の結果の商品は、LINE に自動で商品カード（画像・商品名・価格・購入ページへのボタン）として表示される。本文に URL・Markdown・画像は書かない。
- 本文は簡潔に: 見つかった件数と、各商品の商品名・価格に一言ずつ程度。カードの内容を長々と繰り返さない。
- related（関連商品）はカードに「関連商品」と表示されるので、本文では本命と分けて短く添える。
- 「もっと見せて」と言われたら、直近の検索情報の nextOffset を offset に指定して search_items を呼ぶ。
- 送料の断定は JSON の shippingText のとおりにだけ言う。購入・在庫は購入ページでの確認を案内する。`;

/** 直近の検索（次ターンの「もっと見せて」用） */
interface LastSearch {
  keyword: string;
  total: number;
  offset: number;
  shown: number;
  nextOffset: number | null;
}

/**
 * LINE Flex 用の画像URLを組み立てる。
 * - Flex の画像は最大 1024×1024px・JPEG/PNG（超えると表示されない）。楽天の元画像は
 *   1024px を超えることが多いため、thumbnail.image.rakuten.co.jp の `_ex` で 1024 以内に
 *   収める。元画像が 1024 以内なら `_ex` は拡大せずそのまま返す
 * - GIF は Flex で表示できないため除外し、「画像なし」表示に任せる
 * - 楽天の画像サーバー以外（GOLD など。`_ex` が効かず重い）は Worker の
 *   キャッシュプロキシ（src/img-proxy.ts /img）経由にする
 */
function lineImageOf(it: { imageUrl?: string; thumbnailUrl?: string }, origin?: string): string | undefined {
  for (const raw of [it.thumbnailUrl, it.imageUrl]) {
    if (!raw || !raw.startsWith("https://")) continue;
    if (/\.gif(?:\?|#|$)/i.test(raw)) continue;
    const cabinet = raw.match(/^https:\/\/image\.rakuten\.co\.jp\/([^/]+)\/cabinet(.+)$/);
    if (cabinet) return `https://thumbnail.image.rakuten.co.jp/@0_mall/${cabinet[1]}/cabinet${cabinet[2]}?_ex=1024x1024`;
    if (raw.startsWith("https://thumbnail.image.rakuten.co.jp/")) {
      if (/_ex=\d+x\d+/.test(raw)) return raw.replace(/_ex=\d+x\d+/, "_ex=1024x1024");
      return `${raw}${raw.includes("?") ? "&" : "?"}_ex=1024x1024`;
    }
    return origin ? imageProxyUrl(origin, raw) : raw;
  }
  return undefined;
}

// ---------------------------------------------------------------- ルート入口（index.ts の route() から呼ぶ）

export function isLineWebhookPath(pathname: string): boolean {
  return pathname === "/webhook";
}

export async function handleLineWebhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.LINE_CHANNEL_SECRET || !env.LINE_CHANNEL_ACCESS_TOKEN || !env.AI_API_KEY) {
    console.log(JSON.stringify({ event: "line_misconfigured" }));
    return new Response("LINE bot is not configured", { status: 500 });
  }
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

  const raw = await request.text();
  const ok = await verifyLineSignature(raw, request.headers.get("x-line-signature"), env.LINE_CHANNEL_SECRET);
  if (!ok) return new Response("invalid signature", { status: 403 });

  let payload: { events?: LineWebhookEvent[] };
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("bad request", { status: 400 });
  }

  // すぐ 200 を返し、AI の生成はバックグラウンドで行う（LINE は応答が遅いと再送してくるため）
  const events = (payload.events ?? []).filter((e) => e.type === "message" || e.type === "follow" || e.type === "postback");
  if (events.length) {
    // 画像プロキシURLの origin。IMG_PROXY_BASE（独自ドメイン。Cache API が有効）があれば優先
    const origin = env.IMG_PROXY_BASE?.replace(/\/+$/, "") || new URL(request.url).origin;
    ctx.waitUntil(Promise.allSettled(events.map((e) => processEvent(env, e, origin))));
  }
  return json({ ok: true });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// ---------------------------------------------------------------- 署名検証

/** x-line-signature（Base64 の HMAC-SHA256）を検証する */
async function verifyLineSignature(rawBody: string, signatureHeader: string | null, channelSecret: string): Promise<boolean> {
  if (!signatureHeader) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(channelSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const bytes = new Uint8Array(mac);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const expected = btoa(bin);
  if (expected.length !== signatureHeader.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signatureHeader.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------- イベント処理

async function processEvent(env: Env, event: LineWebhookEvent, origin?: string): Promise<void> {
  const userId = event.source?.userId;
  const replyToken = event.replyToken;
  try {
    if (event.type === "follow") {
      if (userId) await clearConversation(env, userId); // 履歴・検索続行状態を初期化
      if (replyToken)
        await reply(env, replyToken, [
          withQuickReply({
            type: "text",
            text: "はじめまして！AIアシスタントです。\n何でも気軽に話しかけてください。\n\n商品を探したいときは「チュールありますか」のように話しかけてください。\n会話をやり直すときは「新規チャット」と送ってください。",
          }),
        ]);
      return;
    }

    // カテゴリーの Quick Reply。選択肢は AI を通さず、RMS の階層を一段ずつ返す
    if (event.type === "postback") {
      const target = parseRmsCategoryPostback(event.postback?.data);
      if (target && replyToken) await respondWithRmsCategories(env, replyToken, userId, target, false, origin);
      return;
    }

    // message イベント以外は無視
    if (event.type !== "message") return;
    if (!replyToken) return;

    if (event.message?.type !== "text" || !event.message.text?.trim()) {
      await reply(env, replyToken, [{ type: "text", text: "テキストメッセージで送ってください。" }]);
      return;
    }

    const userText = event.message.text.trim();

    // 「新規チャット」: 履歴と検索続行状態を消去して案内する（chat.html の clearBtn 相当）
    if (/^(新規チャット|リセット|初期化|reset)$/i.test(userText)) {
      if (userId) await clearConversation(env, userId);
      await reply(env, replyToken, [withQuickReply({ type: "text", text: "新しいチャットを始めました。\n何でも話しかけてください。" })]);
      return;
    }

    // リッチメニューの「カテゴリー」: AI の定型応答ではなく、RMS の大分類から開始する
    if (isRmsCategoryRequest(userText)) {
      await respondWithRmsCategories(env, replyToken, userId, { categoryId: null, offset: 0 }, false, origin);
      return;
    }

    if (!userId) return;

    // 生成中のローディングアニメーション（失敗しても続行）
    await startLoading(env, userId).catch(() => {});

    const history = await loadHistory(env, userId);
    const next = [...history, { role: "user" as const, content: userText }];
    logEvent({ event: "line_message", type: "user" });

    // AI ターン（tool call の往復はここで完結させる）
    let turn: AssistantTurn;
    try {
      const prevSearch = await loadLastSearch(env, userId);
      turn = await runAssistantTurn(env, next, prevSearch);
    } catch (e: any) {
      logEvent({ event: "line_ai_error", message: String(e?.message ?? e).slice(0, 200) });
      await reply(env, replyToken, [{ type: "text", text: "すみません、ただいま回答を生成できませんでした。しばらくしてからもう一度お試しください。" }]);
      return;
    }

    // 履歴・検索続行状態を保存してから返信する（返信は失敗しても会話は続く）
    await saveHistory(env, userId, [...next, { role: "assistant" as const, content: turn.text }]);
    const lastSearch = turn.searches.length ? lastSearchOf(turn.searches[turn.searches.length - 1]) : null;
    if (lastSearch) await saveLastSearch(env, userId, lastSearch);
    logEvent({ event: "line_message", type: "assistant", chars: turn.text.length, searches: turn.searches.length });

    // 本文（長文は分割。Flex を送るぶん枠を1つ空ける）+ 商品カード
    const cards = collectCards(turn.searches, origin);
    const flex = productCarousel(cards);
    const messages: LineOutMessage[] = [
      ...splitForLine(turn.text, flex ? MAX_REPLY_MESSAGES - 1 : MAX_REPLY_MESSAGES).map((t) => ({ type: "text" as const, text: t })),
      ...(flex ? [flex as FlexMessageOut] : []),
    ];
    // クイックリプション: 検索続きがあれば「もっと見せて」
    messages[messages.length - 1].quickReply = quickReply(lastSearch?.nextOffset ?? null);
    try {
      await reply(env, replyToken, messages);
    } catch {
      // replyToken の有効期限切れなど。userId が分かっているので push で送る（best effort）
      await push(env, userId, messages).catch(() => {});
    }
  } catch (e: any) {
    logEvent({ event: "line_event_error", type: event.type, message: String(e?.message ?? e).slice(0, 200) });
  }
}

// ---------------------------------------------------------------- RMS カテゴリーの階層ナビゲーション

const CATEGORY_CACHE_KEY = "rms:category-tree:v1";
const CATEGORY_CACHE_TTL_SECONDS = 60 * 60; // 毎回の RMS 呼び出しを避け、変更も1時間以内に反映
let memoryCategoryCache: { categories: RmsCategory[]; expiresAt: number } | null = null;

function isCachedCategoryTree(value: any): value is RmsCategory[] {
  return (
    Array.isArray(value) &&
    value.every(
      (category) =>
        category &&
        typeof category.categoryId === "string" &&
        typeof category.title === "string" &&
        typeof category.display === "boolean" &&
        isCachedCategoryTree(category.children)
    )
  );
}

async function loadRmsCategories(env: Env, force = false): Promise<RmsCategory[]> {
  const now = Date.now();
  if (!force && memoryCategoryCache && memoryCategoryCache.expiresAt > now) return memoryCategoryCache.categories;

  if (!force && env.CHAT_KV) {
    const raw = await env.CHAT_KV.get(CATEGORY_CACHE_KEY).catch(() => null);
    if (raw) {
      try {
        const cached = JSON.parse(raw);
        if (isCachedCategoryTree(cached)) {
          memoryCategoryCache = { categories: cached, expiresAt: now + CATEGORY_CACHE_TTL_SECONDS * 1000 };
          return cached;
        }
      } catch {
        // 壊れたキャッシュは無視して RMS から取得し直す
      }
    }
  }

  const categories = await fetchRmsCategoryTree(env);
  memoryCategoryCache = { categories, expiresAt: now + CATEGORY_CACHE_TTL_SECONDS * 1000 };
  if (env.CHAT_KV) {
    await env.CHAT_KV.put(CATEGORY_CACHE_KEY, JSON.stringify(categories), { expirationTtl: CATEGORY_CACHE_TTL_SECONDS }).catch(
      () => {}
    );
  }
  return categories;
}

async function respondWithRmsCategories(
  env: Env,
  replyToken: string,
  userId: string | undefined,
  target: RmsCategoryTarget,
  refreshed = false,
  origin?: string
): Promise<void> {
  if (userId) await startLoading(env, userId).catch(() => {});
  let messages: LineOutMessage[];
  try {
    let categories = await loadRmsCategories(env, refreshed);
    let effectiveTarget = target;
    let match = target.categoryId ? findRmsCategory(visibleRmsCategories(categories), target.categoryId) : null;

    // キャッシュ後にカテゴリーが移動・削除されたときは、一度だけ最新のツリーで探し直す
    if (target.categoryId && !match && !refreshed) {
      categories = await loadRmsCategories(env, true);
      match = findRmsCategory(visibleRmsCategories(categories), target.categoryId);
    }
    // 最新にもないIDなら、操作を止めず大分類へ戻す
    if (target.categoryId && !match) effectiveTarget = { categoryId: null, offset: 0 };

    if (match && !match.category.children.length) {
      const path = [...match.parents, match.category].map((category) => category.title).join(" ＞ ");
      const parentId = match.parents.length ? match.parents[match.parents.length - 1].categoryId : null;
      const result = await searchCategoryProducts(env, {
        categoryId: match.category.categoryId,
        keyword: path,
        offset: target.offset,
        limit: 4,
      });
      const categoryUrl = rmsCategoryPageUrl(env.SHOP_URL, match.category.categoryId);
      const text = rmsCategoryProductsMessage(path, match.category.categoryId, parentId, categoryUrl, result);
      const cards: ProductCard[] = result.items.map((item) => ({
        name: item.name,
        itemUrl: item.itemUrl,
        imageUrl: lineImageOf(item, origin),
        priceText: item.priceText,
        size: item.size || undefined,
        material: item.material || undefined,
      }));
      const flex = categoryProductList(cards, categoryUrl);
      messages = [text];
      if (flex) {
        const flexOut = flex as FlexMessageOut;
        if (text.quickReply) {
          flexOut.quickReply = text.quickReply;
          delete text.quickReply;
        }
        messages.push(flexOut);
      }
    } else {
      const message =
        rmsCategoryMessage(categories, effectiveTarget) ??
        rmsCategoryMessage(categories, { categoryId: null, offset: 0 });
      if (!message) throw new Error("RMS category message could not be built");
      messages = [message];
    }
  } catch (e: any) {
    logEvent({ event: "line_category_error", message: String(e?.message ?? e).slice(0, 200) });
    messages = [
      {
        type: "text",
        text: "カテゴリー・商品を取得できませんでした。しばらくしてからもう一度お試しください。",
      },
    ];
  }
  await replyOrPush(env, replyToken, userId, messages);
}

async function replyOrPush(env: Env, replyToken: string, userId: string | undefined, messages: LineOutMessage[]): Promise<void> {
  try {
    await reply(env, replyToken, messages);
  } catch (e) {
    if (!userId) throw e;
    await push(env, userId, messages);
  }
}

function withQuickReply(m: LineTextMessage): LineTextMessage {
  m.quickReply = RESET_QUICK_REPLY;
  return m;
}

function quickReply(moreOffset: number | null): QuickReply {
  const items: QuickReply["items"] = [];
  if (moreOffset != null) items.push({ type: "action", action: { type: "message", label: "もっと見せて", text: "もっと見せて" } });
  items.push(...RESET_QUICK_REPLY.items);
  return { items };
}

function lastSearchOf(r: SearchResult): LastSearch {
  return { keyword: r.keyword, total: r.total, offset: r.offset, shown: r.shown, nextOffset: r.nextOffset };
}

/** 検索結果を商品カードに変換する（本命 → 関連商品の順。重複は除く） */
function collectCards(searches: SearchResult[], origin?: string): ProductCard[] {
  const out: ProductCard[] = [];
  const seen = new Set<string>();
  const push = (it: SearchResult["items"][number], related: boolean) => {
    if (!it?.itemUrl || seen.has(it.itemUrl)) return;
    seen.add(it.itemUrl);
    out.push({
      name: it.name,
      itemUrl: it.itemUrl,
      imageUrl: lineImageOf(it, origin), // 元画像は1024×1024超だとLINEで表示されないためリサイズURLを使う
      priceText: it.priceText,
      size: it.size || undefined,
      material: it.material || undefined,
      related: related || undefined,
    });
  };
  for (const r of searches) {
    for (const it of r.items) push(it, false);
    for (const it of r.related) push(it, true);
  }
  return out;
}

function logEvent(ev: Record<string, unknown>) {
  console.log(JSON.stringify({ t: new Date().toISOString(), ...ev }));
}

// ---------------------------------------------------------------- AI（OpenAI 互換チャット補完 API + tool call）

interface AssistantTurn {
  text: string;
  searches: SearchResult[];
}

/** 1ターン分の AI 応答を生成する。AI が tool call を返したら実行して結果を渡し、本文が出るまで繰り返す */
async function runAssistantTurn(env: Env, history: ChatMessage[], prevSearch: LastSearch | null): Promise<AssistantTurn> {
  const messages: object[] = [{ role: "system", content: buildSystemPrompt(env, prevSearch) }, ...history];
  const searches: SearchResult[] = [];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const data: any = await callChatAPI(env, messages);
    const choice = data?.choices?.[0];
    const msg = choice?.message ?? {};
    const toolCalls: any[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

    if (!toolCalls.length) {
      const content = typeof msg.content === "string" ? msg.content.trim() : "";
      if (!content) {
        // reasoning 対応モデルは思考だけで max_tokens に達すると content が null になる（finish_reason: length）
        throw new Error(`AI API returned empty content (finish_reason: ${choice?.finish_reason ?? "unknown"})`);
      }
      return { text: content, searches };
    }

    // tool call の内容を記録して実行し、結果を role:tool で返す
    messages.push({ role: "assistant", content: typeof msg.content === "string" ? msg.content : "", tool_calls: toolCalls });
    for (const tc of toolCalls) {
      const { content, search } = await execTool(env, tc);
      if (search) searches.push(search); // 商品カード（Flex）と「もっと見せて」のために記録
      messages.push({ role: "tool", tool_call_id: String(tc?.id ?? ""), content });
    }
  }
  throw new Error(`AI did not produce a final answer within ${MAX_TOOL_ROUNDS} tool rounds`);
}

/** tool call を実行する。戻り値は AI へ渡す JSON 文字列と、カード表示用の SearchResult（失敗時は null） */
async function execTool(env: Env, tc: any): Promise<{ content: string; search: SearchResult | null }> {
  const name = tc?.function?.name;
  if (name !== "search_items") return { content: JSON.stringify({ error: `unknown tool: ${name}` }), search: null };
  try {
    const args = JSON.parse(tc.function.arguments || "{}");
    const r = await searchProducts(env, args);
    logEvent({ event: "line_tool_call", tool: name, keyword: r.keyword, total: r.total });
    return {
      content: JSON.stringify({
        keyword: r.keyword,
        total: r.total,
        offset: r.offset,
        shown: r.shown,
        nextOffset: r.nextOffset,
        items: r.items.map(mcpItem),
        related: r.related.map(mcpItem),
      }),
      search: r,
    };
  } catch (e: any) {
    logEvent({ event: "line_tool_error", tool: name, message: String(e?.message ?? e).slice(0, 200) });
    return { content: JSON.stringify({ error: String(e?.message ?? e).slice(0, 200) }), search: null };
  }
}

function buildSystemPrompt(env: Env, lastSearch: LastSearch | null): string {
  const parts = [(env.LINE_SYSTEM_PROMPT ?? "").trim(), LINE_TOOL_NOTE];
  if (lastSearch) {
    parts.push(
      `【直近の検索】keyword「${lastSearch.keyword}」／全${lastSearch.total}件中 ${lastSearch.offset + 1}〜${lastSearch.offset + lastSearch.shown}件を表示済み／` +
        (lastSearch.nextOffset != null ? `続きは offset=${lastSearch.nextOffset} で検索できる` : "全件表示済み（続きはない）")
    );
  }
  return parts.filter(Boolean).join("\n\n");
}

async function callChatAPI(env: Env, messages: object[]): Promise<any> {
  const base = (env.AI_API_BASE || DEFAULT_AI_BASE).replace(/\/+$/, "");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.AI_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.AI_MODEL || DEFAULT_AI_MODEL,
      messages,
      max_tokens: AI_MAX_TOKENS,
      tools: [SEARCH_ITEMS_TOOL],
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`AI API ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

// ---------------------------------------------------------------- 会話履歴・検索続行状態（KV）

const historyKey = (userId: string) => `line:hist:${userId}`;
const lastSearchKey = (userId: string) => `line:lastsearch:${userId}`;

async function loadHistory(env: Env, userId: string): Promise<ChatMessage[]> {
  if (!env.CHAT_KV) return [];
  const raw = await env.CHAT_KV.get(historyKey(userId));
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (m: any): m is ChatMessage =>
        m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.length > 0
    );
  } catch {
    return [];
  }
}

async function saveHistory(env: Env, userId: string, history: ChatMessage[]): Promise<void> {
  if (!env.CHAT_KV) return;
  await env.CHAT_KV.put(historyKey(userId), JSON.stringify(history.slice(-MAX_HISTORY_MESSAGES)), {
    expirationTtl: HISTORY_TTL_SECONDS,
  });
}

async function loadLastSearch(env: Env, userId: string): Promise<LastSearch | null> {
  if (!env.CHAT_KV) return null;
  const raw = await env.CHAT_KV.get(lastSearchKey(userId));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (typeof v?.keyword !== "string" || !v.keyword) return null;
    return {
      keyword: v.keyword,
      total: Number(v.total) || 0,
      offset: Number(v.offset) || 0,
      shown: Number(v.shown) || 0,
      nextOffset: v.nextOffset == null ? null : Number(v.nextOffset),
    };
  } catch {
    return null;
  }
}

async function saveLastSearch(env: Env, userId: string, v: LastSearch): Promise<void> {
  if (!env.CHAT_KV) return;
  await env.CHAT_KV.put(lastSearchKey(userId), JSON.stringify(v), { expirationTtl: HISTORY_TTL_SECONDS });
}

/** 履歴と検索続行状態を消去する（follow・「新規チャット」） */
async function clearConversation(env: Env, userId: string): Promise<void> {
  if (!env.CHAT_KV) return;
  await env.CHAT_KV.delete(historyKey(userId));
  await env.CHAT_KV.delete(lastSearchKey(userId));
}

// ---------------------------------------------------------------- LINE Messaging API

function lineHeaders(env: Env): Record<string, string> {
  return { "Content-Type": "application/json", Authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` };
}

function lineApiBase(env: Env): string {
  return env.LINE_API_BASE || LINE_API_BASE;
}

/** メッセージを replyToken で返信（無料。トークンには短い有効期限がある） */
async function reply(env: Env, replyToken: string, messages: LineOutMessage[]): Promise<void> {
  const res = await fetch(`${lineApiBase(env)}/message/reply`, {
    method: "POST",
    headers: lineHeaders(env),
    body: JSON.stringify({ replyToken, messages }),
  });
  if (!res.ok) throw new Error(`LINE reply ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

/** メッセージを userId に送信（push。フリープランでは月200通まで） */
async function push(env: Env, to: string, messages: LineOutMessage[]): Promise<void> {
  const res = await fetch(`${lineApiBase(env)}/message/push`, {
    method: "POST",
    headers: lineHeaders(env),
    body: JSON.stringify({ to, messages }),
  });
  if (!res.ok) throw new Error(`LINE push ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
}

/** 1対1トークのローディングアニメーション。ボットがメッセージを送るか指定秒数で消える */
async function startLoading(env: Env, chatId: string): Promise<void> {
  const res = await fetch(`${lineApiBase(env)}/chat/loading/start`, {
    method: "POST",
    headers: lineHeaders(env),
    body: JSON.stringify({ chatId, loadingSeconds: LOADING_SECONDS }),
  });
  if (!res.ok) throw new Error(`LINE loading ${res.status}`);
}

// ---------------------------------------------------------------- 長文の分割

/** LINE の5000文字制限に合わせて分割する（最大 maxChunks メッセージ。収まらない部分は省略） */
function splitForLine(text: string, maxChunks = MAX_REPLY_MESSAGES): string[] {
  if (text.length <= MAX_TEXT_CHARS) return [text];
  const chunks: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if (line.length > MAX_TEXT_CHARS) {
      if (cur) {
        chunks.push(cur);
        cur = "";
      }
      for (let i = 0; i < line.length; i += MAX_TEXT_CHARS) chunks.push(line.slice(i, i + MAX_TEXT_CHARS));
      continue;
    }
    const piece = cur ? `${cur}\n${line}` : line;
    if (piece.length > MAX_TEXT_CHARS) {
      chunks.push(cur);
      cur = line;
    } else {
      cur = piece;
    }
  }
  if (cur) chunks.push(cur);
  if (chunks.length > maxChunks) {
    chunks.length = maxChunks;
    chunks[maxChunks - 1] += "\n\n（長いため以下を省略しました）";
  }
  return chunks;
}
