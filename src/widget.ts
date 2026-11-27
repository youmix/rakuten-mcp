/**
 * 商品カード ウィジェット（検証用 MCP 接続先だけで使用）
 *
 * - 共通 HTML テンプレートは1つ。PC 4列 / スマートフォン 2列
 * - search_items の structuredContent（items[]: name, itemUrl, imageUrl, priceText, size, material）をそのまま描画
 * - 画像と商品名は楽天の購入ページ（itemUrl）へのリンク
 *
 * タイムアウト対策（MCP Apps 仕様 2026-01-26 に準拠）:
 * - メッセージ受信を登録してから、必ず ui/initialize を送り、応答後に ui/notifications/initialized を送る
 *   （ホストは initialized を受け取るまでツール結果を送らない。旧版は ChatGPT でこれを送っていなかった）
 * - ChatGPT 互換の window.openai.toolOutput / openai:set_globals でも描画（どちらか早い方）
 * - 外部スクリプト・外部フォントなし（インラインのみ）。画像ドメインは CSP で許可
 * - 高さを ui/notifications/size-changed と window.openai.notifyIntrinsicHeight で通知
 * - URI は旧ウィジェットと別（-v2）。旧 URI の紐付けの影響を受けない
 */

export const WIDGET_URI = "ui://widget/southernwind-cards-v3.html"; // v3: 関連商品欄を追加
/** ChatGPT は以前の URI を保持し続けるため、過去の URI でも同じ最新 HTML を返す（URI を変えると表示されなくなる） */
export const WIDGET_URI_ALIASES = ["ui://widget/southernwind-cards-v2.html"];
export const WIDGET_MIME = "text/html;profile=mcp-app";

const IMAGE_DOMAINS = ["https://image.rakuten.co.jp"];
const LINK_DOMAINS = ["https://item.rakuten.co.jp"];

/** resources/list・resources/read の _meta */
export const WIDGET_RESOURCE_META = {
  ui: { csp: { resourceDomains: IMAGE_DOMAINS, connectDomains: [] as string[] }, prefersBorder: false },
  "openai/widgetCSP": { resource_domains: IMAGE_DOMAINS, connect_domains: [] as string[], redirect_domains: LINK_DOMAINS },
  "openai/widgetDescription": "サザンウインドの検索結果を、商品画像・商品名・販売価格・サイズ・素材のカードで表示します。",
};

/** search_items に付ける _meta（検証用接続先のみ） */
export const SEARCH_TOOL_WIDGET_META = {
  ui: { resourceUri: WIDGET_URI },
  "openai/outputTemplate": WIDGET_URI,
  "openai/toolInvocation/invoking": "商品を探しています…",
  "openai/toolInvocation/invoked": "商品を表示しました",
};

export const WIDGET_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --ink:#1f1f1f; --muted:#666; --line:#e7e2dc; --bg:#fff; --price:#bf0000; }
  @media (prefers-color-scheme: dark) { :root { --ink:#eee; --muted:#aaa; --line:#3a3a3a; --bg:#1e1e1e; --price:#ff6b6b; } }
  * { box-sizing: border-box; }
  html, body { margin:0; padding:0; background:transparent; }
  body { padding:4px; font-family:-apple-system,"Hiragino Sans","Noto Sans JP",Meiryo,sans-serif; color:var(--ink); }
  .grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; }
  @media (max-width:600px) { .grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; } }
  .card { border:1px solid var(--line); border-radius:12px; overflow:hidden; background:var(--bg); display:flex; flex-direction:column; }
  .card a { color:inherit; text-decoration:none; }
  .img { display:block; aspect-ratio:1/1; background:#f2f2f2; }
  .img img { width:100%; height:100%; object-fit:cover; display:block; }
  .body { padding:8px 10px 10px; display:flex; flex-direction:column; gap:4px; }
  .name { font-size:13px; line-height:1.45; font-weight:600; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
  .name:hover { text-decoration:underline; }
  .price { font-size:15px; font-weight:700; color:var(--price); }
  .meta { font-size:11.5px; color:var(--muted); line-height:1.4; }
  .msg { font-size:13px; color:var(--muted); padding:8px 2px; }
  .rel-head { font-size:12px; font-weight:700; color:var(--muted); margin:14px 2px 6px; }
  .grid.small { grid-template-columns:repeat(6,minmax(0,1fr)); gap:8px; }
  @media (max-width:600px) { .grid.small { grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; } }
  .small .body { padding:6px 7px 8px; gap:2px; }
  .small .name { font-size:11px; font-weight:500; -webkit-line-clamp:2; }
  .small .price { font-size:12px; }
</style>
</head>
<body>
<div id="root"><div class="msg">読み込み中…</div></div>
<script>
(function () {
  var root = document.getElementById("root");
  var rendered = false;
  var nextId = 1;
  var initId = null;
  var linkRequests = {};

  function post(msg) { try { window.parent.postMessage(msg, "*"); } catch (e) {} }
  function request(method, params) { var id = nextId++; post({ jsonrpc: "2.0", id: id, method: method, params: params }); return id; }
  function notify(method, params) { var m = { jsonrpc: "2.0", method: method }; if (params) m.params = params; post(m); }

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function openLink(href) {
    if (window.openai && typeof window.openai.openExternal === "function") {
      try { window.openai.openExternal({ href: href, redirectUrl: false }); return; } catch (e) {}
    }
    linkRequests[request("ui/open-link", { url: href })] = href;
  }

  function link(href, child, cls) {
    var a = el("a", cls); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.addEventListener("click", function (ev) { ev.preventDefault(); openLink(href); });
    a.appendChild(child); return a;
  }

  function reportSize() {
    var h = Math.ceil(document.documentElement.scrollHeight), w = Math.ceil(document.documentElement.scrollWidth);
    notify("ui/notifications/size-changed", { width: w, height: h });
    try { if (window.openai && typeof window.openai.notifyIntrinsicHeight === "function") window.openai.notifyIntrinsicHeight(h); } catch (e) {}
  }

  function render(sc) {
    if (!sc || !Array.isArray(sc.items)) return;
    rendered = true;
    root.replaceChildren();
    if (!sc.items.length && !(Array.isArray(sc.related) && sc.related.length)) { root.appendChild(el("div", "msg", "該当する商品は見つかりませんでした。")); reportSize(); return; }
    var grid = el("div", "grid");
    sc.items.forEach(function (p) { addCard(grid, p, false); });
    root.appendChild(grid);
    var rel = Array.isArray(sc.related) ? sc.related : [];
    if (rel.length) {
      root.appendChild(el("div", "rel-head", "関連商品"));
      var rgrid = el("div", "grid small");
      rel.forEach(function (p) { addCard(rgrid, p, true); });
      root.appendChild(rgrid);
    }
    reportSize();
  }

  function addCard(grid, p, small) {
      if (!p || typeof p.itemUrl !== "string" || p.itemUrl.indexOf("https://item.rakuten.co.jp/") !== 0) return;
      var card = el("div", "card");
      if (p.imageUrl && p.imageUrl.indexOf("https://image.rakuten.co.jp/") === 0) {
        var img = el("img"); img.src = p.imageUrl; img.alt = p.name || ""; img.loading = "lazy"; img.decoding = "async";
        img.addEventListener("load", reportSize);
        card.appendChild(link(p.itemUrl, img, "img"));
      }
      var body = el("div", "body");
      body.appendChild(link(p.itemUrl, document.createTextNode(p.name || ""), "name"));
      if (p.priceText) body.appendChild(el("div", "price", p.priceText));
      if (!small && p.size) body.appendChild(el("div", "meta", "サイズ：" + p.size));
      if (!small && p.material) body.appendChild(el("div", "meta", "素材：" + p.material));
      card.appendChild(body);
      grid.appendChild(card);
  }

  // 1) 受信を先に登録
  window.addEventListener("message", function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (initId !== null && m.id === initId && (m.result || m.error)) {
      notify("ui/notifications/initialized"); // 2) 応答を受けたら initialized を送る
      return;
    }
    if (m.id != null && linkRequests[m.id]) { // ui/open-link が使えなかった場合は通常のリンクで開く
      if (m.error) { try { window.open(linkRequests[m.id], "_blank", "noopener"); } catch (e) {} }
      delete linkRequests[m.id];
      return;
    }
    if (m.method === "ui/notifications/tool-result" && m.params) render(m.params.structuredContent);
  });

  // 3) ChatGPT 互換（window.openai）でも描画
  window.addEventListener("openai:set_globals", function (ev) {
    var g = ev.detail && ev.detail.globals;
    if (g && g.toolOutput) render(g.toolOutput);
  });

  // 4) ハンドシェイク開始（ChatGPT でも必ず送る）
  initId = request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "southernwind-cards", version: "2.0.0" },
    appCapabilities: {}
  });

  if (window.openai && window.openai.toolOutput) render(window.openai.toolOutput);
  if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(document.body);
  reportSize();

  setTimeout(function () { if (!rendered) { root.replaceChildren(el("div", "msg", "商品データを待っています…")); reportSize(); } }, 20000);
})();
</script>
</body>
</html>`;
