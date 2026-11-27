# 楽天RMS 自店商品検索 MCP（Cloudflare Workers）

## ツール
- `search_items` … 商品名キーワード検索（既定4件、商品ページリンク・価格・画像URL付き）
- `get_item` … 管理番号で詳細取得

## デプロイ
```bash
npm install
npx wrangler login
# wrangler.toml の SHOP_URL を自店の店舗URLに書き換え
npx wrangler secret put RMS_SERVICE_SECRET
npx wrangler secret put RMS_LICENSE_KEY
npx wrangler secret put MCP_TOKEN        # 例: openssl rand -hex 24 の出力
npx wrangler deploy
```
※ RMS API は接続元IPに制限がある場合があります（Workers の送信元IPは固定されません）。

## ChatGPT 設定
設定 → アプリとコネクタ → 詳細設定 → 開発者モード ON → コネクタ作成
- MCP サーバー URL: `https://rakuten-mcp.<account>.workers.dev/mcp/<MCP_TOKEN>`
- 認証: なし

## ローカル確認
```bash
cp .dev.vars.example .dev.vars   # 値を入れる
npx wrangler dev
curl -s -X POST localhost:8787/mcp/<MCP_TOKEN> \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_items","arguments":{"keyword":"チュール"}}}'
```
