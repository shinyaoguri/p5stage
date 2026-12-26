/**
 * Beta を閉じたときの行き先 (#1236 / ADR 1214)。
 *
 * 作品もログインも本番と共通なので、画面は本番の同じパスへ送り、API は断る。例外は `/edit` で、
 * 未保存の下書きは Beta のオリジンのブラウザ内にしか無い。転送すると取り出せなくなるので、手元に
 * 保存できる画面 (`pages/beta-closed.astro`) を出す。下書きが無ければ、その画面が本番へ送る。
 */

import { environmentOrigins } from "@p5stage/shared";
import { env } from "cloudflare:workers";

import { jsonError } from "../http/api";
import { localePath } from "../i18n/locale";
import { workerEnvironment } from "../http/edge-cache";

/** Beta を閉じているか。設定は `wrangler.beta.jsonc` の `BETA_CLOSED`。 */
export function betaClosed(): boolean {
  return (
    workerEnvironment() === "beta" &&
    (env as unknown as Record<string, unknown>).BETA_CLOSED === "true"
  );
}

const DRAFTS_PATH = "/edit";

/** 閉じた Beta の応答。`drafts` なら、下書きを取り出す画面を出す。 */
export function closedBetaResponse(
  request: Request,
  url: URL,
  face: "web" | "assets" | "cast",
  localeBase = ""
): Response | "drafts" {
  if (face === "assets")
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  const reads = request.method === "GET" || request.method === "HEAD";
  if (!reads || url.pathname.startsWith("/api/"))
    return jsonError(
      503,
      "beta_closed",
      "Beta は閉じています。未保存の変更は、エディタを開き直すと手元に保存できます。続きは本番で行ってください"
    );
  if (face === "web" && url.pathname === DRAFTS_PATH) return "drafts";
  const production = environmentOrigins("production");
  return new Response(null, {
    status: 302,
    headers: {
      Location:
        (face === "cast"
          ? production.PUBLIC_CAST_ORIGIN
          : production.PUBLIC_WEB_ORIGIN) +
        localePath(localeBase, url.pathname) +
        url.search,
      // また開けるように、転送を覚えさせない。
      "Cache-Control": "no-store",
    },
  });
}
