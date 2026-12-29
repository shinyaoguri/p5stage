/** お知らせを見たことにする (#1558)。`{ at }` は、一覧の応答の `at`。その後のできごとは未読のまま残る。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, readJsonBody } from "../../../lib/http/api";
import { noticeUser } from "../../../lib/notices/api";
import { markNoticesSeen } from "../../../lib/notices/store";

export const prerender = false;

export const PUT: APIRoute = async ({ request, url }) => {
  const auth = await noticeUser(request, url);
  if ("response" in auth) return auth.response;
  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const at = (read.body as { at?: unknown } | null)?.at;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) {
    return jsonError(400, "invalid_input", "見た時刻を読めません");
  }
  // 先の時刻を受けると、これからの知らせまで見たことになる。
  await markNoticesSeen(env.DB, auth.session.user.id, Math.min(at, Date.now()));
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "private, no-store" },
  });
};
