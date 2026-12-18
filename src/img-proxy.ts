/**
 * 楽天ホストの画像を Worker 経由で配信するキャッシュプロキシ（GET /img?u=<URLエンコードした画像URL>）。
 *
 * - GOLD（www.rakuten.ne.jp/gold）は `_ex` パラメータが効かず元サイズ・元ファイルのまま返る。
 *   重い画像を毎回 LINE が取得しにいくと遅く、失敗も増えるため Cloudflare 経由にして
 *   Cache-Control を付け、エッジにキャッシュさせる
 * - キャッシュは2段構え:
 *   1) Workers Cache: レスポンスの Cache-Control により Cloudflare が Worker を実行せず返す
 *   2) Cache API (caches.default): カスタムドメインで動作（workers.dev では何もしないが無害）
 * - 自店の画像URL以外は拒否する（オープンプロキシ化の防止）
 */

const ALLOWED_PREFIXES = [
  "https://www.rakuten.ne.jp/gold/southernwind/",
  "https://image.rakuten.co.jp/southernwind/",
  "https://thumbnail.image.rakuten.co.jp/@0_mall/southernwind/",
];

const CACHE_SECONDS = 60 * 60 * 24; // 24時間

export function isImageProxyPath(pathname: string): boolean {
  return pathname === "/img";
}

/** Flex などで使うプロキシURLを組み立てる（origin はそのまま動く。独自ドメイン化にも追従） */
export function imageProxyUrl(origin: string, raw: string): string {
  return `${origin}/img?u=${encodeURIComponent(raw)}`;
}

export async function handleImageProxy(request: Request, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
  const target = url.searchParams.get("u") ?? "";
  if (!ALLOWED_PREFIXES.some((prefix) => target.startsWith(prefix))) {
    return new Response("not found", { status: 404 });
  }

  const cache = caches.default;
  const key = new Request(target);
  const hit = await cache.match(key);
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set("X-Image-Cache", "hit");
    return res;
  }

  const originRes = await fetch(target, { redirect: "follow" });
  const type = originRes.headers.get("Content-Type") ?? "";
  if (!originRes.ok || !type.startsWith("image/")) {
    return new Response("画像を取得できませんでした", { status: originRes.status === 404 ? 404 : 502 });
  }
  const res = new Response(originRes.body, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
      "X-Image-Cache": "miss",
    },
  });
  ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  return res;
}
