# RMSカテゴリーCLI・LINE階層案内の使い方

このドキュメントでは、次の2つの機能の使い方を説明します。

1. **カテゴリーCLI**: 楽天RMSに登録されている店舗カテゴリーを、階層付きテキストまたはJSONで出力する。
2. **LINE階層案内**: リッチメニューの「カテゴリー」から、大分類 → 中分類 → 小分類…と一段ずつ選び、末端では商品をFlex Messageで表示する。

カテゴリー階層にはRMS Category API 2.0、商品の取得にはRMS Item API 2.0を使用します。商品検索用のAIは、カテゴリー選択時には呼び出しません。

## 前提条件

### CLIだけを使う場合

- Node.js 22.18.0以降（このプロジェクトではNode.js v25.7.0で確認）
- 依存パッケージのインストール
- RMSの `serviceSecret` と `licenseKey`
- RMSのAPI設定で、Category API 2.0の `category.category-trees.get` が有効になっていること

### LINEでも使う場合

上記に加えて、次の設定が必要です。

- Cloudflare Workersへのデプロイ環境
- `RMS_SERVICE_SECRET` と `RMS_LICENSE_KEY` がWorkerのSecretに登録されていること
- LINEボット用のSecretと `CHAT_KV` が設定済みであること
- LINE Developersで `/webhook` が有効になっていること

LINEボット全体の初期設定は、[READMEのLINEボット設定手順](../README.md#line-ボットai-チャット--商品検索)も参照してください。

---

## 1. カテゴリーCLIの使い方

### 1-1. 依存パッケージをインストールする

リポジトリのルートで実行します。

```sh
cd /Users/imac/rakuten-mcp
npm install
```

### 1-2. RMS認証情報を環境変数に設定する

```sh
export RMS_SERVICE_SECRET="実際のserviceSecret"
export RMS_LICENSE_KEY="実際のlicenseKey"
```

認証情報はソースコード・Markdown・JSON出力ファイルには書かず、Gitへコミットしないでください。
CLIは `.dev.vars` を自動では読み込まないため、環境変数を設定してから実行します。

使用後に環境変数を消す場合:

```sh
unset RMS_SERVICE_SECRET RMS_LICENSE_KEY
```

### 1-3. カテゴリーを表示する

```sh
npm run rms:categories
```

直接Node.jsで実行する場合:

```sh
node tools/rms-categories.mjs
```

出力例（名称とカテゴリーIDは例です）:

```text
- 生地を素材で選ぶ [1000000001]
  - 綿・コットン [1000000002]
    - 無地 [1000000003]
- 手芸用品 [1000000010]
  - リボン [1000000011]
```

インデントは親子関係を表します。各項目の `[数字]` がRMSのカテゴリーIDです。
RMSで非表示に設定されているカテゴリーには `（非表示）` が付きます。CLIでは、確認のため非表示カテゴリーも出力します。

### 1-4. JSONで出力する

```sh
npm run rms:categories -- --json
```

出力形式:

```json
[
  {
    "categoryId": "1000000001",
    "title": "生地を素材で選ぶ",
    "display": true,
    "children": [
      {
        "categoryId": "1000000002",
        "title": "綿・コットン",
        "display": true,
        "children": []
      }
    ]
  }
]
```

JSONの各項目:

| 項目 | 型 | 内容 |
|---|---|---|
| `categoryId` | string | RMSのカテゴリーID。階層の選択とカテゴリー内商品検索に使用 |
| `title` | string | RMSに登録されているカテゴリー名 |
| `display` | boolean | RMSの表示設定。`false` のものはLINEには表示しない |
| `children` | array | 一段下のカテゴリー。ない場合は空配列 |

### 1-5. ファイルへ保存する

JSONで `categories.json` に保存する場合:

```sh
npm run rms:categories -- --json --output categories.json
```

テキストで保存する場合:

```sh
npm run rms:categories -- --output categories.txt
```

保存先の親ディレクトリがなければ自動で作成されます。
**同じ名前のファイルが既にある場合は上書きされるため、必要なファイルは事前に退避してください。**
相対パスは、コマンドを実行したディレクトリを基準に解決されます。

### 1-6. CLIオプション一覧

| オプション | 値 | 既定値 | 説明 |
|---|---|---|---|
| `--json` | なし | テキスト出力 | 階層を保ったJSONで出力 |
| `--output <path>` | 保存先パス | 標準出力 | ファイルへ保存。既存ファイルは上書き |
| `--category-set-id <id>` | カテゴリセットID | `0` | 複数カテゴリセットを使う店舗で指定 |
| `--help`、`-h` | なし | なし | コマンドの簡易ヘルプを表示 |

通常の店舗では `--category-set-id` を指定する必要はありません。

---

## 2. LINEでカテゴリーを選ぶ方法

### 2-1. リッチメニューの「カテゴリー」をタップする

トーク画面下部の「カテゴリー」をタップすると、「カテゴリーを教えて」が送信され、ボットがRMSの**大分類**をQuick Replyで表示します。

### 2-2. 大分類 → 中分類 → 小分類の順に選ぶ

1. 大分類をタップすると、その下の中分類が表示されます。
2. 中分類をタップすると、その下の小分類が表示されます。
3. さらに下の階層がある場合は、同じように選択を続けます。4階層以降も「小分類」として表示されます。

タップしたカテゴリー名は、お客様が送信した内容としてトーク内に表示されます。

### 2-3. 商品をFlex Messageで見る

これ以上下の階層がないカテゴリーを選ぶと、RMSのカテゴリー表示順で公開商品を4件ずつFlex Messageに表示します。

各商品は次のレイアウトです。

- **左**: 80px四方の商品画像。タップすると購入ページを開く。
- **右**: 下線付きの商品名・販売価格・サイズ／素材。商品名をタップすると購入ページを開く。
- 画像がない商品には「画像なし」の代替枠を表示する。
- 複数商品は1つのFlex Message内に縦へ並べ、区切り線で区切る。

商品の前には、選択した経路と全件数・表示範囲を案内します。

**カテゴリーページへのURLは一切表示しません。** `category.category-trees.get` にはお客様向けカテゴリーページのURLが含まれないため、URLを推測して生成することもしません。お客様が開けるのは、各商品の画像・商品名に設定した個別購入ページだけです。

```text
「大分類 ＞ 中分類 ＞ 小分類」の商品を表示しています（全20件中 1〜4件目）。
```

5件以上ある場合は「もっと見せて」をタップすると、次の4件を表示します。公開商品が0件の場合はFlex Messageを送らず、商品が見つからないことだけを案内し、「戻る」「大分類へ」で選び直せます。

### 2-4. 操作ボタン

| ボタン | 動作 |
|---|---|
| カテゴリー名 | 一段下の分類へ進む。末端なら商品をFlex Messageで表示 |
| 商品名・商品画像 | その商品の購入ページを開く |
| `もっと見せて` | 同じ末端カテゴリーの次の4商品を表示 |
| `戻る` | 一つ上の階層へ戻る |
| `前へ` | 同じ階層の前の10カテゴリーを表示 |
| `次へ` | 同じ階層の次の10カテゴリーを表示 |
| `大分類へ` | 末端のカテゴリーから大分類の一覧へ戻る |

カテゴリーは1ページ10件ずつ表示されます。11件以上ある階層では「前へ／次へ」が表示されます。

### 2-5. 表示内容の更新について

- RMSで非表示にしたカテゴリーはLINEに表示されません。
- カテゴリーツリーはWorkerのメモリーと `CHAT_KV` に最大1時間キャッシュされます。
- 商品・価格・画像はキャッシュせず、末端カテゴリーや「もっと見せて」を選ぶたびにRMSから取得します。
- RMSでカテゴリーを追加・改名・移動・削除しても、LINEに反映されるまで最大1時間かかります。
- 選択中のカテゴリーがRMS側で削除されていた場合は、一度だけ最新のツリーを取得し直します。それでも見つからない場合は大分類へ戻ります。

---

## 3. LINE機能を設定・公開する

### 3-1. WorkerのSecretを登録する

まだ登録していない値だけ設定します。コマンドを実行すると対話形式で入力できます。

```sh
npx wrangler secret put RMS_SERVICE_SECRET
npx wrangler secret put RMS_LICENSE_KEY
npx wrangler secret put LINE_CHANNEL_SECRET
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put AI_API_KEY
```

RMSのAPI設定で `category.category-trees.get` も有効にしてください。商品検索の権限だけでは、カテゴリーツリーは取得できません。
商品のFlex Message表示には、既存の商品検索と同じItem API 2.0の `items.search` も使用します。

### 3-2. デプロイ前に確認する

```sh
npx tsc --noEmit
npx wrangler deploy --dry-run
```

どちらもエラーなく終了することを確認します。

### 3-3. Workerをデプロイする

```sh
npx wrangler deploy
```

### 3-4. リッチメニューを適用する

すでに現在の「問い合わせ／カテゴリー／特典」メニューを適用済みで、カテゴリー機能だけを更新した場合は、**リッチメニューの再適用は不要です**。Workerのデプロイだけで利用できます。

メニューを新規作成する場合や、画像・定型文を変更した場合:

```sh
LINE_CHANNEL_ACCESS_TOKEN="実際のチャネルアクセストークン" node scripts/line-richmenu.mjs
```

このコマンドは新しいデフォルトリッチメニューを全ユーザーに適用し、古いデフォルトメニューを削除します。

---

## 4. 動作確認

### CLI

1. `npm run rms:categories` を実行する。
2. RMSで作成した大分類・中分類・小分類が、正しい親子関係で表示されることを確認する。
3. `--json` を付けた場合は、JSONとして読み取れることと `children` に下位分類が入ることを確認する。

### LINE

1. スマートフォンのLINEアプリでトークを開き直す。
2. 「カテゴリー」をタップし、AIの定型文や固定リンクではなく、RMSの大分類がボタンで出ることを確認する。
3. 大分類 → 中分類 → 小分類と選び、正しい下位分類だけが出ることを確認する。
4. 「戻る」「前へ／次へ」が正しく動くことを確認する。
5. 末端のカテゴリーで商品がFlex Messageになり、各商品が「左：画像／右：リンク付き商品名・価格」で出ることを確認する。
6. 商品名と画像から正しい購入ページが開くことを確認する。
7. 5件以上あるカテゴリーでは「もっと見せて」で次の4件が出ることを確認する。
8. カテゴリーページへのURLが表示されず、商品の個別購入ページへのリンクだけが出ることを確認する。
9. 商品検索の依頼を送り、従来どおりAI応答と商品カードが出ることも確認する。

Quick Replyのボタンは、LINE for iOS／Androidで確認してください。

---

## 5. エラーと対処方法

### `RMS_SERVICE_SECRET と RMS_LICENSE_KEY を環境変数で指定してください`

CLIを実行する前に、両方の環境変数を設定していない、または別のターミナルで設定した可能性があります。
同じターミナルで設定してから再実行してください。

### `RMS API 401` / `RMS API 403`

次を確認してください。

- `RMS_SERVICE_SECRET` と `RMS_LICENSE_KEY` が正しいか
- 値の前後に余計な空白や引用符が入っていないか
- RMSでCategory API 2.0の `category.category-trees.get` が有効か
- RMS APIの接続元IP制限にかかっていないか

### `RMS API 404`

`--category-set-id` を指定している場合は、カテゴリセットIDを確認してください。
通常の店舗では、オプションを省略して既定値 `0` を使用します。

### `RMS API のカテゴリーツリー形式が想定と異なります`

RMS側のレスポンス仕様またはAPIの設定が変わった可能性があります。
`src/rms-categories.ts` の解析処理を確認してください。

### `不明なオプション` / `オプションの値を指定してください`

`npm run` 経由では、npmのオプションとCLIのオプションを `--` で区切ります。

```sh
npm run rms:categories -- --json --output categories.json
```

### LINEに「カテゴリー・商品を取得できませんでした」と出る

WorkerにRMSのSecretが登録されているか、Category APIの `category.category-trees.get` とItem APIの `items.search` の権限があるかを確認してください。
Cloudflare Workersのログでは、本文やユーザーIDを記録せず `line_category_error` としてエラーを確認できます。

### LINEに以前の固定リンクやAIの回答が出る

- 最新のWorkerを `npx wrangler deploy` でデプロイしたか確認する。
- リッチメニューの「カテゴリー」から送信される文字が `カテゴリーを教えて` になっているか確認する。
- 別のBot・応答メッセージ設定が有効になっていないか確認する。

### RMSでの変更がLINEにすぐ反映されない

キャッシュの有効期限は最大1時間です。時間をおいて再度「カテゴリー」をタップしてください。
Workerを再デプロイしてもKV内のキャッシュは削除されません。

---

## 6. 関連ファイル

| ファイル | 役割 |
|---|---|
| `tools/rms-categories.mjs` | CLIの引数処理・テキスト／JSON・ファイル出力 |
| `src/rms-categories.ts` | RMS Category API 2.0の取得、階層の正規化、カテゴリー検索（URL生成はしない） |
| `src/index.ts` | `categoryId` を指定した公開商品の取得、カテゴリー表示順での4件ずつのページ送り |
| `src/line-categories.ts` | 大分類・中分類・小分類のQuick Reply、商品の続き・戻る・ページ送り、postback解析 |
| `src/flex.ts` | 左に商品画像、右にリンク付き商品名・価格を並べたカテゴリー商品Flex |
| `src/line.ts` | LINE Webhook、カテゴリー用postback処理、1時間キャッシュ、商品取得、返信 |
| `scripts/line-richmenu.mjs` | 「カテゴリーを教えて」を送信するリッチメニューの作成・適用 |
| `wrangler.toml` | Worker・KV・LINEボットの設定 |
