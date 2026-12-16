/** RMS の店舗カテゴリーを、LINE の Quick Reply で一段ずつ選ぶためのメッセージ組み立て。 */

import { findRmsCategory, visibleRmsCategories, type RmsCategory } from "./rms-categories";

export type QuickReplyAction =
  | { type: "message"; label: string; text: string }
  | { type: "postback"; label: string; data: string; displayText?: string }
  | { type: "uri"; label: string; uri: string };

export type QuickReply = { items: { type: "action"; action: QuickReplyAction }[] };

export interface CategoryTextMessage {
  type: "text";
  text: string;
  quickReply?: QuickReply;
}

export interface RmsCategoryTarget {
  /** null は大分類（ツリーのルート） */
  categoryId: string | null;
  offset: number;
}

const ACTION_NAME = "rms_category";
const PAGE_SIZE = 10; // 前へ・次へ・戻るを足しても Quick Reply の上限13件に収める
const LABEL_MAX_CHARS = 20;

export function isRmsCategoryRequest(text: string): boolean {
  return /^(カテゴリー|カテゴリ|カテゴリー一覧|カテゴリーを教えて|カテゴリを教えて)$/.test(text.trim());
}

export function parseRmsCategoryPostback(data: string | undefined): RmsCategoryTarget | null {
  if (!data) return null;
  const params = new URLSearchParams(data);
  if (params.get("action") !== ACTION_NAME) return null;
  const id = params.get("id");
  if (id == null) return null;
  const rawOffset = params.get("offset") ?? "0";
  if (!/^\d+$/.test(rawOffset)) return null;
  const offset = Number(rawOffset);
  if (!Number.isSafeInteger(offset)) return null;
  return { categoryId: id || null, offset };
}

function targetData(categoryId: string | null, offset = 0): string {
  return new URLSearchParams({ action: ACTION_NAME, id: categoryId ?? "", offset: String(offset) }).toString();
}

function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, maxChars - 1).join("") + "…";
}

function postbackItem(label: string, categoryId: string | null, offset = 0, displayText?: string): QuickReply["items"][number] {
  return {
    type: "action",
    action: {
      type: "postback",
      label: truncate(label, LABEL_MAX_CHARS),
      data: targetData(categoryId, offset),
      ...(displayText ? { displayText: truncate(displayText, 300) } : {}),
    },
  };
}

/** Quick Reply に置く「ページを開く」ボタン。URLは label の奥に隠れる（画面にURLを出さない）。 */
function uriItem(label: string, uri: string): QuickReply["items"][number] {
  return { type: "action", action: { type: "uri", label: truncate(label, LABEL_MAX_CHARS), uri } };
}

/**
 * 指定カテゴリーの一段下を表示する。カテゴリーページURLは生成しない。
 * カテゴリーIDが新しいツリーに存在しないときだけ null（呼び出し側で再取得する）。
 */
export function rmsCategoryMessage(allCategories: RmsCategory[], target: RmsCategoryTarget): CategoryTextMessage | null {
  const categories = visibleRmsCategories(allCategories);
  const match = target.categoryId ? findRmsCategory(categories, target.categoryId) : null;
  if (target.categoryId && !match) return null;

  const current = match?.category ?? null;
  const parents = match?.parents ?? [];
  const parentId = current ? (parents.length ? parents[parents.length - 1].categoryId : null) : null;

  if (current && !current.children.length) {
    const path = [...parents, current].map((category) => category.title).join(" ＞ ");
    const items: QuickReply["items"] = [postbackItem("戻る", parentId)];
    if (parentId != null) items.push(postbackItem("大分類へ", null));
    return {
      type: "text",
      text: `「${path}」を選択しました。`,
      quickReply: { items },
    };
  }

  const list = current ? current.children : categories;
  if (!list.length) {
    return { type: "text", text: "現在、表示できるカテゴリーはありません。" };
  }

  const pageCount = Math.ceil(list.length / PAGE_SIZE);
  const requestedPage = Math.floor(target.offset / PAGE_SIZE);
  const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
  const offset = page * PAGE_SIZE;
  const depth = current ? parents.length + 1 : 0;
  const level = depth === 0 ? "大分類" : depth === 1 ? "中分類" : "小分類";
  const pageText = pageCount > 1 ? `\n（${page + 1}/${pageCount}ページ）` : "";
  const items: QuickReply["items"] = list
    .slice(offset, offset + PAGE_SIZE)
    .map((category) => postbackItem(category.title, category.categoryId, 0, category.title));

  if (page > 0) items.push(postbackItem("前へ", current?.categoryId ?? null, offset - PAGE_SIZE));
  if (page + 1 < pageCount) items.push(postbackItem("次へ", current?.categoryId ?? null, offset + PAGE_SIZE));
  if (current) items.push(postbackItem("戻る", parentId));

  return {
    type: "text",
    text: `${current ? `「${current.title}」の` : ""}${level}を選んでください。${pageText}`,
    quickReply: { items },
  };
}

export interface RmsCategoryProductPage {
  total: number;
  offset: number;
  shown: number;
  nextOffset: number | null;
}

/**
 * 末端カテゴリーの商品Flexに添える案内と、続き・戻るのQuick Reply。
 * categoryUrl は楽天のカテゴリーページ（全商品一覧）。商品0件のときは Quick Reply で案内する。
 */
export function rmsCategoryProductsMessage(
  path: string,
  categoryId: string,
  parentId: string | null,
  categoryUrl: string,
  result: RmsCategoryProductPage
): CategoryTextMessage {
  const range = result.shown ? `${result.offset + 1}〜${result.offset + result.shown}件目` : "0件";
  const items: QuickReply["items"] = [];
  if (result.nextOffset != null) {
    items.push(postbackItem("もっと見せて", categoryId, result.nextOffset, "もっと見せて"));
  }
  if (!result.shown && categoryUrl) {
    items.push(uriItem("カテゴリーページを見る", categoryUrl));
  }
  items.push(postbackItem("戻る", parentId));
  if (parentId != null) items.push(postbackItem("大分類へ", null));

  return {
    type: "text",
    text: result.shown
      ? `「${path}」の商品を表示しています（全${result.total}件中 ${range}）。`
      : `「${path}」の公開商品は現在見つかりませんでした。`,
    quickReply: { items },
  };
}
