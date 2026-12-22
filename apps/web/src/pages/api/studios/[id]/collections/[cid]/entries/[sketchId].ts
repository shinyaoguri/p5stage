/**
 * 出した作品をコレクションから外す (#207 / #282、ADR 0035・0043)。作品そのものは消えない。
 *
 * メンバーは自分が出したものだけ、主催は誰のものでも外せる。受付を閉じたスタジオでは外せない
 * (`access.ts` の `canWithdraw` と同じ規則を `deleteEntry` が SQL の条件で守る)。
 * 外せなければ、理由を問わず「無い」と同じ 404。
 *
 * ただし、締切で受付を止めたコレクションの締切後にメンバーが取り下げようとしたら 409 で
 * 理由を言う (#530 / ADR 0089)。主催は外せる。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../../lib/http/api";
import { isSketchId } from "../../../../../../../lib/sketches/id";
import { receivingState } from "../../../../../../../lib/studios/access";
import { isStudioId } from "../../../../../../../lib/studios/id";
import { studioUnavailable } from "../../../../../../../lib/studios/release";
import {
  deleteEntry,
  getEntryContext,
} from "../../../../../../../lib/studios/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "出された作品が見つかりません");
}

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.close");
  if (closed !== null) return closed;
  const userId = auth.session.user.id;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  const sketchId = params.sketchId ?? "";
  if (!isStudioId(id) || !isStudioId(cid) || !isSketchId(sketchId)) {
    return notFound();
  }

  // URL のスタジオと、コレクションの属するスタジオが食い違う呼び出しは受けない。
  const context = await getEntryContext(env.DB, cid, userId, sketchId);
  if (context === null || context.studioId !== id) return notFound();

  const now = Date.now();
  if (context.role === "member" && receivingState(context, now) === "closed") {
    return jsonError(
      409,
      "closed",
      "このコレクションは締切で受付を終えたので、取り下げられません。主催に頼んでください"
    );
  }

  const deleted = await deleteEntry(env.DB, cid, sketchId, userId, now);
  if (!deleted) return notFound();

  return Response.json(
    { deleted: true },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
