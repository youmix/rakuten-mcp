# 楽天RMS 自店商品検索 MCP（Cloudflare Workers）

楽天RMS API で自店（楽天市場「サザンウインド」）の公開商品だけを検索する MCP サーバー。
同じ Worker で LINE ボット（AI チャット + 商品検索）と画像キャッシュプロキシも動かす。

※ 楽天GOLD の Webチャット（`gold/chat.html`）は**別ワーカー**（`ai-chat-sample` の秘密URLつき `/api/chat`）で
   動いており、このリポジトリでは管理しない。本リポジトリの LINE ボットは、その Webチャットと同じ
   体験を LINE 上で提供するもの。

## URL 構成

| URL | 用途 |
|---|---|
| `https://rakuten-mcp.<account>.workers.dev` | 本体（MCP・LINE Webhook・画像プロキシ） |
| `https://img.southernwind.fun` | カスタムドメイン（画像キャッシュ `/img` 用。Cache API が有効になる） |
| `https://ai-chat-sample.<account>.workers.dev/<秘密ID>/api/chat` | 楽天GOLD chat.html（Webチャット）の API。別ワーカー・本リポジトリでは管理しない |

上の2つは同じ Worker に接続される（wrangler.toml の `routes` + `workers_dev = true`）。
LINE の Webhook はどちらのドメインでも受信できる。

## ツール
- `search_items` … 商品名キーワード検索（既定4件、商品ページリンク・価格・画像URL付き）
- `get_item` … 管理番号で詳細取得

## エンドポイント

| パス | 用途 |
|---|---|
| `POST /mcp/<MCP_TOKEN>` | MCP（Streamable HTTP・ステートレス） |
| `POST /webhook` | LINE Messaging API の Webhook（署名検証あり） |
| `GET /img?u=<URLエンコードした画像URL>` | 楽天画像のキャッシュプロキシ（自店ホストのみ・24時間キャッシュ） |
| `GET /health` | 死活確認 |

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

カスタムドメイン（`routes` の `custom_domain`）はデプロイ時に DNS レコードと証明書が自動で作られる。
作成直後はDNS反映・証明書発行まで数分かかることがある。

## ChatGPT 設定
設定 → アプリとコネクタ → 詳細設定 → 開発者モード ON → コネクタ作成
- MCP サーバー URL: `https://rakuten-mcp.<account>.workers.dev/mcp/<MCP_TOKEN>`（カスタムドメインでも可）
- 認証: なし

## ローカル確認
```bash
cp .dev.vars.example .dev.vars   # 値を入れる
npx wrangler dev
curl -s -X POST localhost:8787/mcp/<MCP_TOKEN> \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_items","arguments":{"keyword":"チュール"}}}'
```
ローカル（wrangler dev）では Cache API・カスタムドメインともに無効。画像プロキシはオリジン直取得で動く。

## RMS 店舗カテゴリー一覧 CLI
RMS Category API 2.0 から、店舗カテゴリーを階層どおりに出力する。
詳しい手順は [RMSカテゴリーCLI・LINE階層案内の使い方](docs/rms-categories-line.md) を参照。

```bash
# 大分類 → 中分類 → 小分類…をインデント付きで表示
RMS_SERVICE_SECRET="..." RMS_LICENSE_KEY="..." npm run rms:categories

# 階層を保ったJSONで表示
RMS_SERVICE_SECRET="..." RMS_LICENSE_KEY="..." npm run rms:categories -- --json

# ファイルへ保存（--output だけならテキスト）
RMS_SERVICE_SECRET="..." RMS_LICENSE_KEY="..." npm run rms:categories -- --json --output categories.json
```

既定のカテゴリセットIDは `0`。複数セットを使う店舗では `--category-set-id <id>` を指定する。
RMS のAPI設定では、Category API 2.0 の `category.category-trees.get` を有効にしておく。

## LINE ボット（AI チャット + 商品検索）
`/webhook` に LINE Messaging API の Webhook を受けて、楽天GOLDのWebチャット（chat.html・別ワーカー運用）
と同じ AI チャット（会話履歴付き）を LINE 上で実現する。
履歴はユーザーごとに KV へ保存（24時間で失効・最新20発言）。「新規チャット」と送ると履歴を消去できる。
生成中はローディングアニメーションを表示（ボットが返信するか60秒で消える）。

商品探しの依頼（「チュールありますか」など）には、AI が tool call で `search_items`（MCP と同じ RMS 検索）を呼び、
結果を Flex Message の商品カード（カルーセル・最大10件・関連商品はラベル付き）で返す。
直近の検索も KV に保存しており、検索直後のクイックリプライ「もっと見せて」や
「もっと見せて」との発言で `offset` 続き検索ができる（AI に直近の検索情報をシステムプロンプト経由で渡す）。

### 商品カードの画像（Flex Message の画像制限への対応）

LINE Flex Message の画像には **最大 1024×1024px・JPEG/PNG** という制限がある。元画像をそのまま送ると
表示されないことがあるため、`src/line.ts` の `lineImageOf` が URL を組み替えて送る。

- 元画像（`image.rakuten.co.jp/southernwind/cabinet/…`）は 1024px を超えることが多いため、
  楽天公式サムネイル配信 `thumbnail.image.rakuten.co.jp/@0_mall/…?_ex=1024x1024` に書き換える
  （1024 以内の画像は拡大されずそのまま返る）
- GIF は Flex で表示できないため除外し、「画像なし」表示に任せる
- GOLD（`www.rakuten.ne.jp/gold/…`）は `_ex` が効かず元サイズのまま返るため、
  下記のキャッシュプロキシ `/img` 経由で配信する

### 画像キャッシュプロキシ（/img）

`GET /img?u=<URLエンコードした画像URL>` で楽天ホストの画像を Worker 経由で配信する（`src/img-proxy.ts`）。

- 自店の画像ホストのみ許可（`www.rakuten.ne.jp/gold/southernwind/`・`image.rakuten.co.jp/southernwind/`・
  `thumbnail.image.rakuten.co.jp/@0_mall/southernwind/`）。それ以外は 404
- レスポンスに `Cache-Control: public, max-age=86400` を付け、Cache API にも保存する（24時間・リサイズはしない）
- Cache API は `*.workers.dev` では無効のため、カスタムドメインで運用する
  （wrangler.toml の `routes` + `IMG_PROXY_BASE`。既定 `https://img.southernwind.fun`。
  `workers_dev = true` で workers.dev 側の URL も維持）

AI の送信先は OpenAI 互換 API なら何でもよい（`AI_API_BASE` / `AI_MODEL` は wrangler.toml の `[vars]`）。
既定はさくらのAI Engine（`https://api.ai.sakura.ad.jp/v1`、無料枠は月3,000回、モデル一覧は
[さくらのクラウド マニュアル](https://manual.sakura.ad.jp/cloud/ai-engine/chat-models.html)）。tool call は `gpt-oss-120b` など対応モデルが必要。
OpenRouter を使う場合は `AI_API_BASE = "https://openrouter.ai/api/v1"`・`AI_MODEL = "openai/gpt-4o-mini"` に変える。

### 設定手順
1. LINE Developers で Messaging API チャネルを作成（プロバイダー配下）
2. シークレットとトークンを登録
   ```bash
   npx wrangler secret put LINE_CHANNEL_SECRET       # チャネル基本設定の Channel secret
   npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN # Messaging API 設定の チャネルアクセストークン（長期）
   npx wrangler secret put AI_API_KEY                # さくらのAI Engine（または利用する AI API）のキー
   ```
3. `npx wrangler deploy`
4. LINE Developers コンソール → Messaging API 設定
   - Webhook URL: `https://img.southernwind.fun/webhook`（workers.dev でも可）→ 「検証」で成功すること
   - 「Webhookの利用」を ON
   - LINE Official Account Manager → 応答設定
     - 「応答メッセージ」を OFF（デフォルト応答を止める）
     - 「あいさつメッセージ」はお好みで OFF
5. 友だち追加してメッセージを送る

システムプロンプトは wrangler.toml の `LINE_SYSTEM_PROMPT` で変更する（商品カードの表示ルールは src/line.ts の `LINE_TOOL_NOTE`）。

### リッチメニュー（トーク画面下部の「問い合わせ / カテゴリー / 特典」）
トーク画面下部に3列のメニュー（リッチメニュー）を表示する。画像は `assets/line-richmenu.png`（2500×843、
元は `assets/line-richmenu.svg`）。3つともメッセージ送信アクションで、タップすると定型文が送信され
ボットが**チャット内で**応答する（外部リンクには飛ばさない）。定型文と応答内容:

| タップ | 送信される定型文 | ボットの応答 |
|---|---|---|
| 問い合わせ | 「お問い合わせをしたいです」 | AIがお問い合わせ内容をヒアリング |
| カテゴリー | 「カテゴリーを教えて」 | RMSの大分類をQuick Replyで表示 |
| 特典 | 「特典を教えて」 | AIがLINE / レビュー / メルマガの特典を紹介 |

カテゴリーはAIを通さず、RMSの階層を「大分類 → 中分類 → 小分類…」と一段ずつQuick Replyで表示する。
末端ではRMSのカテゴリー表示順に公開商品を4件ずつFlex Messageで返す。各商品は左に80pxの画像、
右に購入ページへリンクした商品名・価格を配置し、「もっと見せて」で次の4件を取得できる。
末端の商品一覧の末尾に、楽天市場のカテゴリーページ（全商品一覧）へのリンクを置く。URLは表示せずタップで開く形にする。各階層では「戻る」、11件以上では「前へ／次へ」も使える。
ツリーはKVとWorkerメモリーに1時間キャッシュし、非表示カテゴリーは出さない（商品は選択ごとに最新取得）。
実装は `src/line-categories.ts`（メッセージ組み立て）、`src/rms-categories.ts`（RMS階層取得）、
`src/index.ts`（カテゴリー商品検索）、`src/flex.ts`（左画像・右商品名の一覧）、`src/img-proxy.ts`（画像キャッシュ）、`src/line.ts`（Webhook・キャッシュ）。

問い合わせ・特典の応答内容は wrangler.toml の `LINE_SYSTEM_PROMPT` の
「リッチメニューの定型メッセージへの対応」で変更する（変更後 `npx wrangler deploy`）。

```bash
# リッチメニューを適用（画像・定型文の変更時も同じコマンドで再適用）
LINE_CHANNEL_ACCESS_TOKEN="（チャネルアクセストークン）" node scripts/line-richmenu.mjs
```

画像を変えるときは `assets/line-richmenu.svg` を編集して PNG を再生成する（2500×843 固定）:

```bash
npm install --prefix /tmp/resvg @resvg/resvg-js
node -e "const{Resvg}=require('/tmp/resvg/node_modules/@resvg/resvg-js');const fs=require('fs');const r=new Resvg(fs.readFileSync('assets/line-richmenu.svg','utf8'),{fitTo:{mode:'width',value:2500},font:{loadSystemFonts:true,fontDirs:['/System/Library/Fonts','/System/Library/Fonts/Supplemental'],defaultFontFamily:'Hiragino Sans'}});fs.writeFileSync('assets/line-richmenu.png',r.render().asPng())"
```

Flex 商品カード・カテゴリー商品一覧の構造は src/flex.ts（`npx esbuild src/flex.ts --bundle --format=esm --outfile=<dir>/flex.mjs` で単体テスト可能）。
