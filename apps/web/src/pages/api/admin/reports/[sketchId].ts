/**
 * 運営が通報された作品を一覧から外す・戻す (#451 / ADR 0085 の決定 4)。
 *
 * `POST` — `/admin/reports` のフォームから送る (`action=hide|restore`)。処分を書き、
 * その作品の未処理の通報を片付けて、303 で `/admin/reports` へ戻す。クライアントの JS は
 * 使わない (ADR 0034)。
 *
 * 管理者でなければ本文の無い 404 (`/admin` と同じく「ここに何かある」と教えない)。
 * 出どころは JSON の API と同じく確かめる (`rejectForeignOrigin`)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { currentAdmin } from "../../../../lib/admin/access";
import { jsonError, rejectForeignOrigin } from "../../../../lib/http/api";
import {
  isModerationAction,
  moderationHoldFor,
} from "../../../../lib/moderation/report";
import { decideSketchModeration } from "../../../../lib/moderation/store";
import { isSketchId } from "../../../../lib/sketches/id";

export const prerender = false;

/** 処分の後に戻る先。 */
const REPORTS_PAGE = "/admin/reports";

function notFound(): Response {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });
}

export const POST: APIRoute = async ({ params, request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  if ((await currentAdmin(request, now)) === null) return notFound();

  const id = params.sketchId ?? "";
  if (!isSketchId(id)) return notFound();

  let action: FormDataEntryValue | null;
  try {
    action = (await request.formData()).get("action");
  } catch {
    action = null;
  }
  if (!isModerationAction(action)) {
    return jsonError(400, "invalid_action", "操作を読めませんでした");
  }

  if (
    !(await decideSketchModeration(env.DB, id, moderationHoldFor(action), now))
  ) {
    return notFound();
  }
  return new Response(null, {
    status: 303,
    headers: { Location: REPORTS_PAGE, "Cache-Control": "no-store" },
  });
};
