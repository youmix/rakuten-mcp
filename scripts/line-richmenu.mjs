#!/usr/bin/env node
/**
 * LINE リッチメニュー（トーク画面下部の3列メニュー）を作成し、全ユーザーに適用する。
 *
 * 使い方:
 *   LINE_CHANNEL_ACCESS_TOKEN="（Messaging API のチャネルアクセストークン）" node scripts/line-richmenu.mjs
 *
 * - 画像は assets/line-richmenu.png（2500×843 固定。LINE の仕様）を使う
 * - 3つとも「メッセージ送信」アクション: タップすると定型文が送信され、AIボットがチャット内で応答する
 *   （外部リンクには飛ばさない。定型文への応答内容は wrangler.toml の LINE_SYSTEM_PROMPT で変える）
 * - 何度実行してもOK（前のデフォルトのリッチメニューは自動で削除する）
 */
import { readFileSync } from "node:fs";

const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
if (!TOKEN) {
  console.error("使い方: LINE_CHANNEL_ACCESS_TOKEN=\"（チャネルアクセストークン）\" node scripts/line-richmenu.mjs");
  process.exit(1);
}

const API = "https://api.line.me/v2/bot";
const DATA_API = "https://api-data.line.me/v2/bot";

const definition = {
  size: { width: 2500, height: 843 }, // half サイズ（トーク画面の下半分）
  selected: true, // 開いた状態で表示
  name: "southernwind-main",
  chatBarText: "メニュー",
  areas: [
    // 2500÷3 = 833.33… なので 833 / 834 / 833 に分ける（すべてチャット内で完結するメッセージ送信）
    { bounds: { x: 0, y: 0, width: 833, height: 843 }, action: { type: "message", label: "問い合わせ", text: "お問い合わせをしたいです" } },
    { bounds: { x: 833, y: 0, width: 834, height: 843 }, action: { type: "message", label: "カテゴリー", text: "カテゴリーを教えて" } },
    { bounds: { x: 1667, y: 0, width: 833, height: 843 }, action: { type: "message", label: "特典", text: "特典を教えて" } },
  ],
};

const png = readFileSync(new URL("../assets/line-richmenu.png", import.meta.url));
if (png.length < 1000) {
  console.error("assets/line-richmenu.png が正しくありません");
  process.exit(1);
}

async function lineApi(method, path, body, contentType = "application/json") {
  const isData = path.includes("/content");
  const res = await fetch(`${isData ? DATA_API : API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(contentType ? { "Content-Type": contentType } : {}) },
    body: body == null ? undefined : contentType === "application/json" ? JSON.stringify(body) : body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`LINE API ${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

try {
  // 1. 現在のデフォルト（全ユーザー適用中）のリッチメニューID を覚えておく（なければ 404）
  let oldId = null;
  try {
    oldId = (await lineApi("GET", "/user/all/richmenu")).richMenuId ?? null;
  } catch {
    // デフォルト未設定
  }

  // 2. 定義を作成 → 3. 画像をアップロード
  const { richMenuId } = await lineApi("POST", "/richmenu", definition);
  await lineApi("POST", `/richmenu/${richMenuId}/content`, png, "image/png");

  // 4. 全ユーザーに適用（以降に友だち追加したユーザーにも自動で付く）
  await lineApi("POST", `/user/all/richmenu/${richMenuId}`);

  // 5. 古いリッチメニューを削除
  if (oldId && oldId !== richMenuId) {
    await lineApi("DELETE", `/richmenu/${oldId}`).catch((e) => console.warn("古いリッチメニューの削除に失敗（放置でOK）:", e.message));
  }

  console.log(`✅ リッチメニューを適用しました: ${richMenuId}`);
  console.log("   LINEアプリでトーク画面を開き直すと下部に「問い合わせ / カテゴリー / 特典」が表示されます");
} catch (e) {
  console.error("❌ 失敗:", e.message);
  process.exit(1);
}
