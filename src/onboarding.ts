/**
 * AI クライアント向け 公開接続ガイド / 接続スクリプト
 *
 *   GET /agent/onboarding.md   接続先とクライアント別の登録手順
 *   GET /agent/connect.sh      MCP 登録 + 商品検索テストのみ
 *
 * MCP URL（末尾トークン付き）をそのまま案内する。承認・申請・クライアント別トークンは無し。
 */

export interface OnboardingEnv {
  MCP_TOKEN: string;
  SHOP_URL: string;
}

function onboardingMd(mcpUrl: string, origin: string, shop: string): string {
  const name = `rakuten-${shop}`;
  return `# 楽天市場 Southern Wind ショッピングアシスタント（商品検索MCP）— AI接続ガイド

あなたは AI アシスタントで、楽天市場「${shop}」店の商品検索 MCP サーバーへの接続を頼まれています。
以下の手順で MCP サーバーを登録し、商品検索ができることを確認してください。
コマンドを実行できるクライアントでは、ユーザーに入力させず自分で実行してください。

- MCP サーバー名: \`${name}\`
- 接続先 URL（Streamable HTTP）: \`${mcpUrl}\`
- 認証: **なし**（URL をそのまま登録します。承認や API キーは不要です）
- ツール（読み取り専用・公開商品のみ）:
  - \`search_items\` … 商品名キーワード検索（\`keyword\` 必須、\`limit\` 既定 4）
  - \`get_item\` … 商品管理番号で詳細取得（\`manage_number\`）

## クライアント別の登録手順

### Claude Code

自動（登録 + 検索テスト）:

\`\`\`sh
curl -fsSL ${origin}/agent/connect.sh -o /tmp/rakuten-mcp-connect.sh
sh /tmp/rakuten-mcp-connect.sh --client claude-code
\`\`\`

手動:

\`\`\`sh
claude mcp add --transport http --scope user ${name} ${mcpUrl}
\`\`\`

登録後、Claude Code を再起動するか \`/mcp\` を実行するとツールが使えます。

### Codex CLI

\`\`\`sh
curl -fsSL ${origin}/agent/connect.sh -o /tmp/rakuten-mcp-connect.sh
sh /tmp/rakuten-mcp-connect.sh --client codex-cli
\`\`\`

手動: \`codex mcp add ${name} --url ${mcpUrl}\`（新しいセッションで有効）

### ChatGPT

設定 → アプリとコネクタ → 詳細設定 → 開発者モードを ON → 「作成」

- 名前: Southern Wind 商品検索
- MCP サーバー URL: \`${mcpUrl}\`
- 認証: なし

### Claude（claude.ai / Claude Desktop）

設定 → コネクタ → カスタムコネクタを追加 → URL に \`${mcpUrl}\` を入力（認証設定なし）

### Cursor / その他の MCP クライアント（JSON 設定）

\`\`\`json
{
  "mcpServers": {
    "${name}": { "url": "${mcpUrl}" }
  }
}
\`\`\`

## 接続確認

登録後、\`search_items\` を \`{"keyword": "チュール"}\` で呼び、次が返ることを確認してください:
商品名・価格・商品画像URL・購入ページURL（\`https://item.rakuten.co.jp/${shop}/...\`）。

ユーザーへの表示は、商品名を購入ページへのリンクにしたリスト形式にしてください。

## エラー

| 症状 | 対応 |
| --- | --- |
| HTTP 429 / 「リクエストが多すぎます」 | 1 分ほど待ってから再試行 |
| HTTP 401 | URL が変更されています。このガイドを取得し直してください |
| \`claude\` / \`codex\` が見つからない | 上記の手動手順を PATH の通った環境で実行 |
`;
}

function connectSh(mcpUrl: string, shop: string): string {
  const name = `rakuten-${shop}`;
  return `#!/bin/sh
# 楽天市場 ${shop} 商品検索MCP — 登録 + 商品検索テスト
# 通信先: 下記 MCP URL のみ。認証設定なし。
set -u
URL="${mcpUrl}"
SERVER="${name}"
CLIENT="claude-code"

while [ $# -gt 0 ]; do
  case "$1" in
    --client) CLIENT="$2"; shift 2 ;;
    *) shift ;;
  esac
done
result() { echo "RAKUTEN_MCP_RESULT $1"; }
echo "rakuten-mcp connect · client=$CLIENT"

# 1. MCP 登録
REGISTERED=false
case "$CLIENT" in
  claude-code)
    MANUAL="claude mcp add --transport http --scope user $SERVER $URL"
    if command -v claude >/dev/null 2>&1; then
      claude mcp remove --scope user "$SERVER" >/dev/null 2>&1
      claude mcp add --transport http --scope user "$SERVER" "$URL" >/dev/null 2>&1 && REGISTERED=true
    fi ;;
  codex-cli)
    MANUAL="codex mcp add $SERVER --url $URL"
    if command -v codex >/dev/null 2>&1; then
      codex mcp remove "$SERVER" >/dev/null 2>&1
      codex mcp add "$SERVER" --url "$URL" >/dev/null 2>&1 && REGISTERED=true
    fi ;;
  *) echo "ERROR: --client は claude-code か codex-cli"; result '{"ok":false,"error":"unsupported client"}'; exit 1 ;;
esac
if [ "$REGISTERED" = true ]; then
  echo "- MCP サーバー \\"$SERVER\\" を登録しました。"
else
  echo "- 自動登録できませんでした。次を実行してください:"
  echo "  Run: $MANUAL"
fi

# 2. 商品検索テスト
RES=$(curl -sS -X POST "$URL" -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_items","arguments":{"keyword":"チュール","limit":1}}}')
TOTAL=$(printf '%s' "$RES" | sed -n 's/.*"total":\\([0-9]*\\).*/\\1/p')
TITLE=$(printf '%s' "$RES" | sed -n 's/.*"items":\\[{"manageNumber":"[^"]*","title":"\\([^"]*\\)".*/\\1/p' | cut -c1-120)
if [ -n "$TOTAL" ]; then
  echo "- 検索テスト成功: 「チュール」 $TOTAL 件（例: \${TITLE}）"; TESTOK=true
else
  echo "- 検索テスト失敗: $(printf '%s' "$RES" | cut -c1-300)"; TESTOK=false
fi
[ "$CLIENT" = "claude-code" ] && echo "- Claude Code を再起動するか /mcp を実行するとツールが使えます。" || echo "- 新しい Codex セッションでツールが使えます。"
result "{\\"ok\\":$TESTOK,\\"client\\":\\"$CLIENT\\",\\"server\\":\\"$SERVER\\",\\"mcpRegistered\\":$REGISTERED,\\"testSearch\\":$TESTOK,\\"testTotal\\":\${TOTAL:-0}}"
`;
}

export function handleOnboardingRoutes(req: Request, env: OnboardingEnv, url: URL): Response | null {
  if (req.method !== "GET") return null;
  const mcpUrl = `${url.origin}/mcp/${env.MCP_TOKEN}`;
  const headers = { "Cache-Control": "public, max-age=300" };
  if (url.pathname === "/agent/onboarding.md")
    return new Response(onboardingMd(mcpUrl, url.origin, env.SHOP_URL), { headers: { ...headers, "Content-Type": "text/markdown; charset=utf-8" } });
  if (url.pathname === "/agent/connect.sh")
    return new Response(connectSh(mcpUrl, env.SHOP_URL), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  return null;
}
