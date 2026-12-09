/**
 * gold/agent/top.html: カテゴリーごとの上位4商品（商品名・購入ページ）を1ページにまとめる。価格は変わることがあるので載せない。
 *
 * 秘密の呪文にこのページのURLを直接書くことで、リンク先のページを開けないAI（無料版の Claude など）でも、
 * 呪文のURLを1回開くだけで商品を紹介できるようにする。画像は AI が画像検索で出す。image_url は、検索結果がその商品の画像かを見比べるために載せる。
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = join(dirname(fileURLToPath(import.meta.url)), "..", "gold", "agent");
  const data = JSON.parse(await readFile(join(out, "products.json"), "utf8"));
  await writeFile(join(out, "top.html"), topPage(data.categories, data.products, data.generatedAt));
  console.log(`出力: ${join(out, "top.html")}（${data.categories.length}カテゴリー）`);
}
