/**
 * コレクションの結果を発表する (POST)・伏せる (DELETE)。主催だけ (#533 / ADR 0093 の決定 3)。
 *
 * 発表すると、出された作品に付けた印がメンバーにも非所属者にも (行が見える人に) 見え、印の順に
 * 先頭へ並ぶ。主催だけのコレクションは同時に「メンバーに見せる」(`hosts_only` を外す)。
 * 締切や受付の終わりでは自動で発表しない。伏せると印は主催だけのものに戻る (主催だけには戻さない)。
 *
 * 主催でない・コレクションが無い・既にその状態、はどれも同じ 404 (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../lib/http/api";
import { isStudioId } from "../../../../../../lib/studios/id";
import { studioUnavailable } from "../../../../../../lib/studios/release";
import {
  publishResults,
  unpublishResults,
} from "../../../../../../lib/studios/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "コレクションが見つかりません");
}

function handle(published: boolean): APIRoute {
  return async ({ request, url, params }) => {
    const foreign = rejectForeignOrigin(request, url);
    if (foreign !== null) return foreign;

    const auth = await requireSession(request, Date.now());
    if ("response" in auth) return auth.response;
    const closed = studioUnavailable(
      request,
      auth.session,
      published ? "studio.host" : "studio.close"
    );
    if (closed !== null) return closed;

    const id = params.id ?? "";
    const cid = params.cid ?? "";
    // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
    if (!isStudioId(id) || !isStudioId(cid)) return notFound();

    const change = published ? publishResults : unpublishResults;
    const changed = await change(
      env.DB,
      id,
      cid,
      auth.session.user.id,
      Date.now()
    );
    if (!changed) return notFound();

    return Response.json(
      { published },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  };
}

export const POST = handle(true);
export const DELETE = handle(false);
