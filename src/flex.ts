/**
 * LINE Flex Message（商品カードのカルーセル）を組み立てる純粋関数。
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
  contents: { type: "carousel"; contents: object[] };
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
