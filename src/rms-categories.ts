/**
 * 楽天 RMS Category API 2.0 の店舗カテゴリーツリー取得（CLI・LINE 共通）。
 * 読み取り専用。カテゴリセットを指定しない店舗では、既定の categorySetId = "0" を使う。
 */

const RMS_BASE = "https://api.rms.rakuten.co.jp/es/2.0";

export interface RmsCategoryEnv {
  RMS_SERVICE_SECRET: string;
  RMS_LICENSE_KEY: string;
  RMS_API_BASE?: string;
}

export interface RmsCategory {
  categoryId: string;
  title: string;
  display: boolean;
  children: RmsCategory[];
}

interface RawCategoryNode {
  category?: {
    categoryId?: string;
    title?: string;
    categoryFeatures?: { display?: boolean };
  };
  children?: RawCategoryNode[];
}

export interface RmsCategoryMatch {
  category: RmsCategory;
  parents: RmsCategory[];
}

/** RMS から店舗カテゴリーの全階層を取得する。非表示カテゴリーも display=false として返す。 */
export async function fetchRmsCategoryTree(env: RmsCategoryEnv, categorySetId = "0"): Promise<RmsCategory[]> {
  const { RMS_SERVICE_SECRET: serviceSecret, RMS_LICENSE_KEY: licenseKey } = env;
  if (!serviceSecret || !licenseKey) {
    throw new Error("RMS_SERVICE_SECRET と RMS_LICENSE_KEY を環境変数で指定してください");
  }

  const url = new URL(
    `${(env.RMS_API_BASE || RMS_BASE).replace(/\/+$/, "")}/categories/shop-category-trees/category-set-ids/${encodeURIComponent(categorySetId)}`
  );
  url.search = new URLSearchParams({ categoryfields: "TITLE,CATEGORY_FEATURES" }).toString();
  const auth = "ESA " + btoa(`${serviceSecret}:${licenseKey}`);
  const res = await fetch(url, { headers: { Authorization: auth } });
  if (!res.ok) throw new Error(`RMS API ${res.status}: ${(await res.text()).slice(0, 500)}`);

  const data: any = await res.json();
  if (Array.isArray(data?.errors) && data.errors.length) {
    throw new Error(`RMS API error: ${JSON.stringify(data.errors).slice(0, 500)}`);
  }
  const nodes = data?.rootNode?.children;
  if (!Array.isArray(nodes)) throw new Error("RMS API のカテゴリーツリー形式が想定と異なります");
  return normalizeNodes(nodes);
}

function normalizeNodes(nodes: RawCategoryNode[]): RmsCategory[] {
  const out: RmsCategory[] = [];
  for (const node of nodes) {
    const categoryId = String(node?.category?.categoryId ?? "").trim();
    const title = String(node?.category?.title ?? "").trim();
    if (!categoryId || !title) continue;
    out.push({
      categoryId,
      title,
      display: node.category?.categoryFeatures?.display !== false,
      children: normalizeNodes(Array.isArray(node.children) ? node.children : []),
    });
  }
  return out;
}

/** LINE には表示設定が有効なカテゴリーだけを出す（非表示の親の配下も出さない）。 */
export function visibleRmsCategories(categories: RmsCategory[]): RmsCategory[] {
  return categories
    .filter((category) => category.display)
    .map((category) => ({ ...category, children: visibleRmsCategories(category.children) }));
}

/** カテゴリーIDから、現在のカテゴリーと親の経路を探す。 */
export function findRmsCategory(
  categories: RmsCategory[],
  categoryId: string,
  parents: RmsCategory[] = []
): RmsCategoryMatch | null {
  for (const category of categories) {
    if (category.categoryId === categoryId) return { category, parents };
    const found = findRmsCategory(category.children, categoryId, [...parents, category]);
    if (found) return found;
  }
  return null;
}

/**
 * お客様向けの楽天市場 店舗内カテゴリーページ。
 * 正式URLはカテゴリーIDを10桁ゼロ埋めした形式（例: c/0000000160）。
 * RMS APIが返すIDをそのまま使う c/160 は404になるため、必ずゼロ埋めする。
 * URLは画面に表示せず、リンク（タップで開く）としてだけ使う。
 */
export function rmsCategoryPageUrl(shop: string, categoryId: string): string {
  return `https://item.rakuten.co.jp/${encodeURIComponent(shop)}/c/${categoryId.padStart(10, "0")}`;
}
