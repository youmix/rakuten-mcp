# 楽天GOLD「AI接客ガイド」ページの作り直し手順（MCP経由）

楽天GOLD の AI 向けページを、MCP（Cloudflare Workers）から取った最新の商品データで作り直す手順です。

## 作り直すファイル

| ファイル | 本番の置き場所 |
|---|---|
| `gold/agent/skill.html`（AI接客ガイド） | `https://www.rakuten.ne.jp/gold/southernwind/agent/` |
| `gold/agent/items.html`（全商品一覧） | `https://www.rakuten.ne.jp/gold/southernwind/agent/` |
| `gold/agent/c/*.html`（カテゴリー別ページ 55 ファイル） | `https://www.rakuten.ne.jp/gold/southernwind/agent/c/` |

`gold/assistant.html`（秘密の呪文のボタンページ）は手書きのページです。スクリプトでは作り直しません。

## しくみ

1. `tools/build-gold.mjs --source worker` が、MCP の `search_items` をキーワードごとに呼びます。
2. MCP（`src/index.ts`、Cloudflare Workers の `rakuten-mcp`）が楽天 RMS API を呼び、商品を返します。
   - RMS の認証情報（`RMS_SERVICE_SECRET` と `RMS_LICENSE_KEY`）は Cloudflare 側の secret に保存されています。このフォルダーには入っていません。
3. 返ってきた商品データから、上の表のファイルを作ります。

## 1. 事前準備

- MCP が使う RMS API を動かしておいてください。止めたままだと、商品を取れずに失敗します。
- MCP の URL は、次のどれかで決まります。
  - `--mcp-url` を指定すると、その URL を使います。
  - 環境変数 `MCP_URL` があれば、それを使います。
  - どちらもなければ、`~/.claude.json` に登録してある `rakuten-southernwind` の URL を使います。
- 作業前に `git status` を確かめ、未コミットの変更がない状態にしておいてください（作り直しで上書きされるため）。

## 2. 作り直す

```sh
cd /Users/imac/rakuten-mcp
node tools/build-gold.mjs --source worker
```

- キーワードの数だけ MCP を呼ぶので、数分かかります。
- MCP には「1分 60 回まで」の制限があります。スクリプトは待ちを入れて呼びますが、エラーが出たら 1 分待ってから実行し直してください。

## 3. 差分を確かめる

```sh
git status --short gold/agent
git diff --stat gold/agent
```

次の点を確かめます。

- 商品数・価格・商品名の変化が、実際の変更（新商品・値下げなど）と合っているか。
- 次の書き方が保たれているか。
  - 紹介用マークダウンの画像の行が `![商品画像](https://thumbnail.image.rakuten.co.jp/@0_mall/southernwind/cabinet/…?_ex=200x200)` になっている。`?_ex=200x200` は外さない。
  - 紹介用マークダウンの見出しが「お客様のコピー用。AIは返答にコピーしない」になっている。
  - `skill.html` の「商品表示ルール」が、秘密の呪文と同じ内容（画像は「楽天市場 サザンウインド ＋ 商品名の先頭部分」で画像検索する）になっている。

```sh
grep -c "_ex=200x200" gold/agent/c/*.html | head
grep -rl "AIはこのままコピー\|1字も変更せず" gold/agent   # 何も出なければよい
```

## 4. 本番へアップロードする（FTP）

1. `gold/agent/skill.html` と `gold/agent/items.html` を、`agent` フォルダーへ上書きします。
2. `gold/agent/c/` の `.html` 55 ファイルを、すべて `agent/c` フォルダーへ上書きします。

## 5. 本番が手元と同じか確かめる

楽天はアクセス解析のタグを自動で足します。また、反映に時間がかかることがあります。タグを除いてから比べます。

```sh
cd /Users/imac/rakuten-mcp
ok=0; ng=""
for f in agent/skill.html agent/items.html $(cd gold && ls agent/c/*.html); do
  curl -s "https://www.rakuten.ne.jp/gold/southernwind/$f?nc=$RANDOM" | tr -d '\r' \
    | sed -E 's#<script type="text/template" name="rat".*rat-cdn\.js" async defer></script>##; s#<script type="text/javascript" src="https://r\.r10s\.jp/com/js/d/pa/pa3\.min\.js" async defer></script>##' \
    | cmp -s - "gold/$f" && ok=$((ok+1)) || ng="$ng $f"
done
echo "一致: $ok  不一致:${ng:- なし}"
```

不一致があれば、少し時間をおいてから、もう一度実行します。

## 6. ChatGPT で確かめる

1. 本番のボタンページ（`https://www.rakuten.ne.jp/gold/southernwind/assistant.html`）から ChatGPT を開き、送信します。
2. 「チュール」「麻」などで答え、次の点を見ます。
   - 商品画像が左、商品名リンクと価格が右に並ぶ。
   - 画像が、その商品自身の画像になっている。
   - 「もっと見せて」で続きの商品が出る。

## 7. コミットする

```sh
git add gold/agent tools/build-gold.mjs
git commit -m "GOLD AI接客ガイドの商品データを更新"
git push
```
