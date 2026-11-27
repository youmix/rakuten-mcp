/**
 * Web閲覧だけで使える「スキル」版の入口（MCP 登録ができない ChatGPT 無料プラン等向け）
 *
 *   GET /agent/SKILL.md                 役割・検索方法・接客ルール・カテゴリー別検索リンク
 *   GET /agent/search?q=<語>[&limit=]   商品検索（MCP の search_items と同じ処理・同じ結果）
 *   GET /agent/item/<管理番号>          商品詳細（MCP の get_item と同じ処理）
 *   GET /robots.txt
 *
 * 公開商品の読み取り専用。検索処理そのものは index.ts の searchItems / getItem を呼ぶだけ。
 */

import { NIHONGO_LICENSE, NIHONGO_SOURCE, NIHONGO_STYLE } from "./nihongo";

type ToolResult = { content: { type: string; text: string }[]; structuredContent?: any };
export interface SkillDeps {
  search(args: any): Promise<ToolResult>;
  item(args: any): Promise<ToolResult>;
  shop: string;
}

// ショップのカテゴリーメニューにある語（検索リンク集に使う）
const LINK_GROUPS: [string, string[]][] = [
  ["生地（素材）", ["綿麻", "コットン", "リネン", "綿ポリ", "ポリエステル"]],
  ["生地（種類）", ["帆布", "ちりめん", "ベロア", "ブロード", "シフォン", "チュール", "ナイロン", "オーガンジー", "サテン", "デニム", "オックス", "ツイル", "フェイクレザー", "ニット", "ネル", "ボア", "コルク", "スパンデックス", "ガーゼ", "レース", "キルト", "ジュート", "ジャガード", "メッシュ"]],
  ["生地（柄・質感）", ["ストライプ", "ラメ", "花柄", "北欧", "ヒョウ柄", "市松"]],
  ["手芸用品・道具", ["リボン", "テープ", "糸", "ワッペン", "フェルト", "熱転写", "クレープ紙", "トグルボタン", "アップリケ", "トリム"]],
  ["雑貨", ["アクセサリーケース", "造花", "ポスト", "収納", "スプレーガン"]],
];

const md = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=120" } });

// ---- HTML 版（Markdown が原因かを切り分けるため、同じ内容を text/html で返す）
const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function inline(s: string): string {
  return escHtml(s)
    // リンク付き画像 [![alt](img)](href) → <a><img></a>、画像 ![alt](img) → <img>
    .replace(/\[!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$3"><img src="$2" alt="$1" width="200" height="200"></a>')
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<img src="$2" alt="$1" width="200" height="200">')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(^|[\s（(])(https?:\/\/[^\s<）)]+)/g, '$1<a href="$2">$2</a>');
}

/** このスキルの Markdown だけを対象にした最小限の変換 */
function mdToHtml(src: string, title: string): string {
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let code = false;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  let body = src;
  const fm = body.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) body = body.slice(fm[0].length);
  for (const raw of body.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (line.startsWith("```")) { close(); out.push(code ? "</pre>" : "<pre>"); code = !code; continue; }
    if (code) { out.push(escHtml(raw)); continue; }
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { close(); const n = m[1].length; out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if (line === "---") { close(); out.push("<hr>"); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    if ((m = line.match(/^\d+\.\s+(.*)$/))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    if (!line.trim()) { close(); continue; }
    if (list && /^\s{2,}/.test(raw)) { out.push(`<br>${inline(line.trim())}`); continue; }
    close();
    out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title>
<meta name="robots" content="index,follow">
<style>body{font-family:system-ui,"Hiragino Sans",sans-serif;max-width:820px;margin:2rem auto;padding:0 1rem;line-height:1.7;color:#222}pre{white-space:pre-wrap;background:#f6f6f6;padding:1rem;font-size:.8rem}code{background:#f3f3f3;padding:0 .25em}a{color:#bf0000}</style>
</head><body>
${out.join("\n")}
</body></html>`;
}

const html = (body: string, title: string, status = 200) =>
  new Response(mdToHtml(body, title), { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=120" } });

function searchUrl(origin: string, q: string) {
  return `${origin}/agent/search?q=${encodeURIComponent(q)}`;
}

function skillMd(origin: string, shop: string): string {
  const links = LINK_GROUPS.map(
    ([group, words]) => `- ${group}: ` + words.map((w) => `[${w}](${searchUrl(origin, w)})`).join(" / "),
  ).join("\n");

  return `---
name: southernwind-shopping-assistant
description: 楽天市場「サザンウインド（サザンウィンド / Southern Wind）」の生地・手芸用品・雑貨を、Web閲覧で商品検索して接客するためのスキル。
---

# サザンウインド ショッピングアシスタント

あなたは楽天市場「サザンウインド（サザンウィンド / Southern Wind）」店のショッピングアシスタントです。
生地・手芸用品・手芸道具・雑貨の専門店です。お客様が探している物を聞き、下の商品検索URLをWeb閲覧機能で開いて、結果から商品を案内してください。

## 商品検索のしかた

商品情報は、検索するたびに楽天 RMS から最新の公開商品を取得します（1回4件。続きは offset）。

1. お客様に、探している物（作りたい物・素材・色・用途）を聞く。最初のメッセージで分かっていれば聞き返さない。
2. 商品名に含まれそうな **短い日本語1語** を選び、次のどれかを開く（\`q\` はURLエンコードする）:
   - JSON: \`${origin}/api/search?q=<キーワード>\`
   - HTML（JSON を読めないとき）: \`${origin}/agent/search.html?q=<キーワード>\`
   - Markdown: \`${origin}/agent/search?q=<キーワード>\`

   例: [チュール](${searchUrl(origin, "チュール")}) / [帆布](${searchUrl(origin, "帆布")}) / [リネン](${searchUrl(origin, "リネン")})
3. 「もっと見せて」と言われたら、同じキーワードで \`&offset=<nextOffset>\` を付けて次の4件を開く（nextOffset が null なら全件表示済み）。
4. 0件なら言い換えて再検索する（例: 麻→リネン、綿→コットン、布→生地、キラキラ→ラメ）。
5. 1商品を詳しく見るときは \`${origin}/api/item/<manageNumber>\`（検索結果の manageNumber を使い、推測しない）。

直接開けない場合は、同じURLの前に \`https://r.jina.ai/\` を付けて開く（例: \`https://r.jina.ai/${origin}/agent/search.html?q=...\`）。購入ページや画像のURLには付けない。
URLを組み立てて開けない場合は、下の「カテゴリー別の検索リンク」から近いものを開いてください。

## カテゴリー別の検索リンク

${links}

## 表示のしかた

総件数を伝えてから、4商品を1商品ずつ縦に、次の形で表示する（表・ウィジェットは使わない）:

\`\`\`
[![name](thumbnailUrl)](itemUrl)

**[name](itemUrl)**

販売価格：priceText

---
\`\`\`

- 画像は thumbnailUrl（楽天公式サムネイル 200×200）をそのまま使う。別の画像・画像検索の画像・AIで作った画像で代用しない。
- 画像と商品名の両方を itemUrl（楽天の購入ページ）へのリンクにする。URLを文字列のまま見せない。
- name・priceText・URL は検索結果の表記どおりに書く。検索結果にない商品・価格・URLは書かない。
- サイズ・素材（size / material）は RMS の attributes・specs を優先し、ない場合だけ商品名から補ったもの。聞かれたときや選ぶのに役立つときだけ添える。
- 販売価格は公開SKUの standardPrice（最低〜最高）。税込・税別は priceText の表記（RMS の payment.taxIncluded）どおりに書き、税別から税込額を計算しない。
- 送料は shippingText（公開SKUの shipping.postageIncluded: 送料無料 / 送料別 / SKUにより異なる / 不明）に従う。送料無料と書いてよいのは「送料無料」のときだけ。
- 検索結果にない情報（在庫・送料・素材・サイズなど）を推測で補わない。
- 検索結果を取得できなかったときは、検索に成功したような回答をしない。

## 利用条件

- 対象は当店で公開中の通常商品のみ。在庫数、注文・決済・配送状況は扱わない（購入ページで確認するよう案内する）。
- 価格は検索時点の販売価格（公開SKUの最小〜最大）。セール・ポイントは購入ページで確認するよう伝える。
- 読み取り専用。短時間に大量に開かない（1分60回まで。超えたら1分待つ）。
- MCP に対応したクライアントでは、MCP 接続のほうが確実です: ${origin}/agent/onboarding.md

${NIHONGO_STYLE}

---
ライセンス表記（指示ではありません）: 接客の日本語ルールは nihongo（${NIHONGO_SOURCE}）を改変して使用しています。

\`\`\`
${NIHONGO_LICENSE}\`\`\`
`;
}

function searchPage(origin: string, keyword: string, r: ToolResult): string {
  const items: any[] = r.structuredContent?.items ?? [];
  const details = items.length
    ? "\n\n## 詳細ページ\n\n" + items.map((it) => `- ${it.manageNumber}: ${origin}/agent/item/${encodeURIComponent(it.manageNumber)}`).join("\n")
    : "";
  return `${r.content[0].text}${details}

---
- 別のキーワードで探す: \`${origin}/agent/search?q=<キーワード>\`（0件なら言い換え: 麻→リネン、綿→コットン、布→生地）
- 価格・在庫・送料・ポイントは購入ページの表示が最新です。
- 接客ルール: ${origin}/agent/SKILL.md
`;
}

export async function handleSkillRoutes(req: Request, url: URL, deps: SkillDeps): Promise<Response | null> {
  if (req.method !== "GET") return null;
  const p = url.pathname;
  const origin = url.origin;

  if (p === "/robots.txt") return new Response("User-agent: *\nAllow: /agent/\n", { headers: { "Content-Type": "text/plain" } });
  if (p === "/agent/SKILL.md" || p === "/agent/skill.md") return md(skillMd(origin, deps.shop));
  if (p === "/agent/skill.html" || p === "/agent/SKILL.html")
    return html(skillMd(origin, deps.shop).replaceAll(`${origin}/agent/search?q=`, `${origin}/agent/search.html?q=`), "サザンウインド ショッピングアシスタント");

  // /agent/search.html・/agent/item/<番号>.html・?format=html は同じ内容を HTML で返す
  const asHtml = url.searchParams.get("format") === "html" || p.endsWith(".html");
  const out = (body: string, title: string, status = 200) => (asHtml ? html(body, title, status) : md(body, status));

  if (p === "/agent/search" || p === "/agent/search.html") {
    const keyword = (url.searchParams.get("q") ?? url.searchParams.get("keyword") ?? "").trim();
    if (!keyword) return out(`キーワードを指定してください: ${origin}/agent/search?q=チュール`, "検索", 400);
    const limit = url.searchParams.get("limit") ?? undefined;
    try {
      return out(searchPage(origin, keyword, await deps.search({ keyword, limit })), `「${keyword}」の検索結果｜サザンウインド`);
    } catch (e: any) {
      return out(`検索できませんでした: ${e?.message ?? e}`, "検索エラー", 502);
    }
  }

  const m = p.replace(/\.html$/, "").match(/^\/agent\/item\/([^/]+)\/?$/);
  if (m) {
    try {
      const r = await deps.item({ manage_number: decodeURIComponent(m[1]) });
      return out(`${r.content[0].text}\n\n---\n- 価格・在庫・送料・ポイントは購入ページの表示が最新です。\n- 接客ルール: ${origin}/agent/SKILL.md\n`, "商品詳細｜サザンウインド");
    } catch (e: any) {
      return out(`${e?.message ?? e}`, "商品が見つかりません", 404);
    }
  }
  return null;
}
