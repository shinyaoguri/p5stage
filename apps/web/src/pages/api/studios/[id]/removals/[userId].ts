/**
 * 外した記録を取り消し、その人をメンバーに戻す (#364 / ADR 0072)。主催だけ。
 *
 * 外した人は招待 URL からも「参加する」からも戻れないので、戻すのは主催のこの操作に限る
 * (#364 の決定 4)。戻せなければ (主催でない・外した記録が無い) 理由を問わず同じ 404 を
 * 返す (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId } from "../../../../../lib/studios/id";
import { parseMemberUserId } from "../../../../../lib/studios/input";
import { studioUnavailable } from "../../../../../lib/studios/release";
import { restoreMember } from "../../../../../lib/studios/store";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";

export const prerender = false;

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const userId = parseMemberUserId(params.userId);
  if (!isStudioId(id) || userId === null) {
    return jsonError(404, "not_found", "スタジオか外した人が見つかりません");
  }

  const restored = await restoreMember(
    env.DB,
    id,
    auth.session.user.id,
    userId,
    Date.now()
  );
  if (!restored) {
    return jsonError(404, "not_found", "スタジオか外した人が見つかりません");
  }

  return Response.json(
    { role: "member" },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
