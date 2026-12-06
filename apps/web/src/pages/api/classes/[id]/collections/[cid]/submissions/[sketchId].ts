/**
 * 出した作品をコレクションから外す (#207 / ADR 0035)。作品そのものは消えない。
 *
 * 学生は自分が出したものだけ、教員は誰のものでも外せる。終了したクラスでは外せない
 * (`access.ts` の `canWithdraw` と同じ規則を `deleteSubmission` が SQL の条件で守る)。
 * 外せなければ、理由を問わず「無い」と同じ 404。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isClassId } from "../../../../../../../lib/classes/id";
import {
  deleteSubmission,
  getSubmitContext,
} from "../../../../../../../lib/classes/store";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../../lib/http/api";
import { isSketchId } from "../../../../../../../lib/sketches/id";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "提出が見つかりません");
}

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const userId = auth.session.user.id;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  const sketchId = params.sketchId ?? "";
  if (!isClassId(id) || !isClassId(cid) || !isSketchId(sketchId)) {
    return notFound();
  }

  // URL のクラスと、コレクションの属するクラスが食い違う呼び出しは受けない。
  const context = await getSubmitContext(env.DB, cid, userId);
  if (context === null || context.classId !== id) return notFound();

  const deleted = await deleteSubmission(env.DB, cid, sketchId, userId);
  if (!deleted) return notFound();

  return Response.json(
    { deleted: true },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
