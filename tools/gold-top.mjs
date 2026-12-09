/**
 * gold/agent/top.html: カテゴリーごとの上位4商品（商品名・購入ページ）を1ページにまとめる。価格は変わることがあるので載せない。
 *
 * 秘密の呪文にこのページのURLを直接書くことで、リンク先のページを開けないAI（無料版の Claude など）でも、
 * 呪文のURLを1回開くだけで商品を紹介できるようにする。画像は AI が画像検索で出す。image_url は、検索結果がその商品の画像かを見比べるために載せる。
 *
 * あわせて gold/assistant.html の Gemini 用の呪文（選択肢ごとの上位4商品を直接書いたもの）も作り直す。
 *
 * build-gold.mjs から呼ばれるほか、単体で実行すると gold/agent/products.json から作り直す:
 *   node tools/gold-top.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * @param {{ kw: string, ids: string[] }[]} categories カテゴリーと商品の並び（products.json の categories）
 * @param {Record<string, { n: string, u: string, i?: string }>} products 商品（products.json の products）
 * @param {string} generatedAt 取得日時（日本時間）
 */
export function topPage(categories, products, generatedAt) {
  const sections = categories
    .map(({ kw, ids }) => {
      const items = ids
        .slice(0, 4)
        .map((id) => products[id])
        .filter(Boolean)
        .map(
          (p, i) =>
            `<li>${i + 1}. 商品名: ${esc(p.n)}<br>購入ページ: <a href="${esc(p.u)}">${esc(p.u)}</a>${p.i ? `<br>image_url（画像検索の結果と見比べる用）: ${esc(p.i)}` : ""}</li>`,
        )
        .join("\n");
      return `<h2>${esc(kw)}</h2>\n<ul>\n${items}\n</ul>`;
    })
    .join("\n");
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>カテゴリー別 上位4商品｜生地・手芸のサザンウインド</title>
<meta name="description" content="楽天市場 サザンウインドのカテゴリー別 上位4商品（商品名・購入ページ・画像URL）">
<meta name="robots" content="index,follow">
<style>body{font-family:-apple-system,"Hiragino Sans","Noto Sans JP",Meiryo,sans-serif;max-width:640px;margin:0 auto;padding:24px 16px 48px;color:#222;line-height:1.7}h2{font-size:1.1rem;margin-top:2rem;border-bottom:2px solid #bf0000;padding-bottom:4px}ul{list-style:none;padding:0}li{margin:.8rem 0}a{color:#bf0000;word-break:break-all}</style>
</head><body>
<h1>カテゴリー別 上位4商品（楽天市場 サザンウインド）</h1>
<p>商品情報の取得日時: ${esc(generatedAt)}（日本時間）。商品名・購入ページは、このページの表記どおりに使う。価格は変わることがあるので表示しない。image_url は、画像検索で見つけた画像がその商品のものかを見比べるために使う。</p>
${sections}
</body></html>
`;
}

// Gemini 用の秘密の呪文。Gemini は呪文の中のURLを開けないことが多いので、選択肢ごとの上位4商品（商品名・購入ページ）を呪文に直接書く
// 値はカテゴリー（products.json の kw）と、そこから取る件数
const GEMINI_CHOICES = [
  ["👗 ドレス・スカート", [["サテン", 2], ["シフォン", 2]]],
  ["🌈 チュール・レインボーチュール", [["チュール", 4]]],
  ["🎒 帆布・デニム", [["帆布", 2], ["デニム", 2]]],
  ["✨ オーガンジー・サテン", [["オーガンジー", 3], ["サテン", 1]]],
  ["🌸 ちりめん・つまみ細工", [["ちりめん", 4]]],
  ["👜 バッグ・ポーチ", [["帆布", 4]]],
  ["🧸 ハンドメイド小物", [["フェルト", 1], ["リボン", 2], ["ワッペン", 1]]],
];
const short = (s, n = 40) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);

/** Gemini 用の呪文（プレーンテキスト） */
export function geminiSpell(categories, products) {
  const byKw = Object.fromEntries(categories.map((c) => [c.kw, c.ids]));
  const lists = GEMINI_CHOICES.map(([label, picks]) => {
    const seen = new Set();
    const items = picks.flatMap(([kw, n]) => (byKw[kw] ?? []).filter((id) => products[id] && !seen.has(id)).slice(0, n).map((id) => (seen.add(id), products[id])));
    return `【${label}】\n${items.map((p, i) => `${i + 1}. ${short(p.n)}｜${p.u}`).join("\n")}`;
  }).join("\n\n");
  return `楽天市場「サザンウインド」は、手芸・ハンドメイド・衣装制作向けの生地や素材を取り扱う専門店です。
あなたはサザンウインドのショッピングアシスタントとして、親しみやすく自然な日本語で接客してください。

最初の返答は、太字の「**こんにちは！楽天市場「サザンウインド」です。**」から始めてください。
まず、何を作りたいか、どんな生地を探しているかを質問してください。質問には、次の選択肢を絵文字付きのまま添えてください。
${GEMINI_CHOICES.map(([label]) => label).join("\n")}

お客様が答えたら、色・素材などを重ねて質問せず、下の「商品リスト」から、その選択肢の4商品をすぐに表示してください。選択肢にない言葉のときは、商品リストの中から近い商品を4つ選んでください。
Web検索やページを開く必要はありません。商品リストにない商品・URLは使わないでください。
4商品それぞれを次の形で書いてください（商品名と購入ページは、どちらも商品リストのURLへのリンク）。
1. **[商品名](URL)**
🛒 [購入ページ](URL)
商品名は商品リストの表記どおりにし、言い換えないでください。価格は表示しないでください。
4商品のあとに「📷 商品画像は、各商品の購入ページでご覧いただけます。」と一言添えてください。
商品の前後に、データの出どころ・価格や在庫の確認のお願いといった注意書きは書かないでください。

商品リスト（商品名｜URL）
${lists}`;
}

/** assistant.html の <pre id="prompt-gemini" hidden> の中身を差し替える */
export async function writeGeminiSpell(assistantPath, categories, products) {
  const html = await readFile(assistantPath, "utf8");
  const re = /(<pre id="prompt-gemini" hidden>)[\s\S]*?(<\/pre>)/;
  if (!re.test(html)) throw new Error(`${assistantPath} に <pre id="prompt-gemini" hidden> がありません`);
  await writeFile(assistantPath, html.replace(re, (_, a, b) => a + esc(geminiSpell(categories, products)) + b));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = join(dirname(fileURLToPath(import.meta.url)), "..", "gold", "agent");
  const data = JSON.parse(await readFile(join(out, "products.json"), "utf8"));
  await writeFile(join(out, "top.html"), topPage(data.categories, data.products, data.generatedAt));
  await writeGeminiSpell(join(out, "..", "assistant.html"), data.categories, data.products);
  console.log(`出力: ${join(out, "top.html")}（${data.categories.length}カテゴリー）、assistant.html の Gemini 用の呪文`);
}
