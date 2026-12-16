/**
 * LINE Flex Message（商品カードのカルーセル・カテゴリー商品一覧）を組み立てる純粋関数。
 * line.ts から使う。環境に依存しないので単体テストできる。
 *
 * LINE の Flex Message 制約:
 * - carousel は最大12バブル → 余裕をもって10に抑える
 * - Flex Message JSON 全体で 50KB まで → 商品名・価格のみで十分収まる
 * - text の size は xs / sm / md / lg / xl / xxl / 3xl…（xxs は存在しない）
 */

export interface ProductCard {
  name: string;
  itemUrl: string;
  imageUrl?: string;
  priceText: string;
  size?: string;
  material?: string;
  /** 関連商品（本命の検索結果ではない）ときはカードに小さくラベルを出す */
  related?: boolean;
}

const MAX_BUBBLES = 10;

export interface FlexMessage {
  type: "flex";
  altText: string;
  contents: object;
}

/** 商品カードのカルーセルを組み立てる。カードが0件なら null（テキストだけ送る） */
export function productCarousel(cards: ProductCard[]): FlexMessage | null {
  const bubbles = cards.slice(0, MAX_BUBBLES).map(cardToBubble);
  if (!bubbles.length) return null;
  return {
    type: "flex",
    altText: `商品を${bubbles.length}件見つけました`,
    contents: { type: "carousel", contents: bubbles },
  };
}

function cardToBubble(card: ProductCard): object {
  const body: object[] = [];
  if (card.related) body.push({ type: "text", text: "関連商品", size: "xs", color: "#999999" });
  body.push({ type: "text", text: card.name || "（無題）", wrap: true, size: "sm", weight: "bold", maxLines: 3 });
  if (card.priceText) body.push({ type: "text", text: card.priceText, size: "sm", color: "#bf0000", margin: "md", wrap: true });
  const specs = [card.size, card.material].filter(Boolean).join("／");
  if (specs) body.push({ type: "text", text: specs, size: "xs", color: "#888888", margin: "md", wrap: true, maxLines: 2 });

  const bubble: { type: "bubble"; body: object; hero?: object; footer?: object } = {
    type: "bubble",
    body: { type: "box", layout: "vertical", contents: body },
  };
  if (card.imageUrl) {
    bubble.hero = {
      type: "image",
      url: card.imageUrl,
      size: "full",
      aspectRatio: "1:1",
      aspectMode: "cover",
      action: { type: "uri", label: "商品を見る", uri: card.itemUrl },
    };
  }
  bubble.footer = {
    type: "box",
    layout: "vertical",
    contents: [{ type: "button", action: { type: "uri", label: "購入ページへ", uri: card.itemUrl }, style: "primary" }],
  };
  return bubble;
}

/**
 * カテゴリー別の商品一覧（1バブル・最大4件）。
 * 各行は左に80pxの商品画像、右に購入ページへリンクした商品名・価格・サイズ/素材を並べる。
 * categoryUrl を渡すと末尾に楽天のカテゴリーページ（全商品一覧）へのリンクを置く。
 * URLそのものは表示せず、タップで開く形にする。
 */
export function categoryProductList(cards: ProductCard[], categoryUrl?: string): FlexMessage | null {
  const selected = cards.slice(0, 4);
  if (!selected.length) return null;
  const contents: object[] = [];
  for (const [index, card] of selected.entries()) {
    if (index) contents.push({ type: "separator", margin: "lg", color: "#eeeeee" });
    contents.push(categoryProductRow(card, index > 0));
  }
  if (categoryUrl) contents.push(...categoryPageLink(categoryUrl));
  return {
    type: "flex",
    altText: `カテゴリーの商品を${selected.length}件表示しています`,
    contents: {
      type: "bubble",
      body: { type: "box", layout: "vertical", contents },
    },
  };
}

/** 商品一覧の末尾に置く「全商品を見る」リンク。URLは action.uri の奥に隠れる。 */
function categoryPageLink(categoryUrl: string): object[] {
  return [
    { type: "separator", margin: "lg", color: "#eeeeee" },
    {
      type: "text",
      text: "このカテゴリーの商品をすべて見る",
      wrap: true,
      size: "sm",
      color: "#1769aa",
      decoration: "underline",
      margin: "md",
      align: "center",
      gravity: "center",
      action: { type: "uri", label: "開く", uri: categoryUrl },
    },
  ];
}

function categoryProductRow(card: ProductCard, separated: boolean): object {
  const action = { type: "uri", label: "購入ページへ", uri: card.itemUrl };
  const image: object = card.imageUrl
    ? {
        type: "image",
        url: card.imageUrl,
        size: "80px",
        aspectRatio: "1:1",
        aspectMode: "cover",
        flex: 0,
        action,
      }
    : {
        type: "box",
        layout: "vertical",
        width: "80px",
        height: "80px",
        flex: 0,
        backgroundColor: "#f5f5f5",
        justifyContent: "center",
        alignItems: "center",
        contents: [{ type: "text", text: "画像なし", size: "xs", color: "#999999" }],
        action,
      };
  const details: object[] = [
    {
      type: "text",
      text: card.name || "（無題）",
      wrap: true,
      size: "sm",
      weight: "bold",
      maxLines: 4,
      color: "#1769aa",
      decoration: "underline",
      action,
    },
  ];
  if (card.priceText) details.push({ type: "text", text: card.priceText, size: "sm", color: "#bf0000", wrap: true });
  const specs = [card.size, card.material].filter(Boolean).join("／");
  if (specs) details.push({ type: "text", text: specs, size: "xs", color: "#888888", wrap: true, maxLines: 2 });

  return {
    type: "box",
    layout: "horizontal",
    spacing: "md",
    alignItems: "center",
    ...(separated ? { margin: "lg" } : {}),
    contents: [image, { type: "box", layout: "vertical", flex: 1, spacing: "xs", contents: details }],
  };
}
