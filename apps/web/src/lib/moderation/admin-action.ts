/**
 * 管理画面のフォームから送る処分の操作 (#451 / #529 / ADR 0085 の決定 4)。
 *
 * 作品 (`/api/admin/reports/:sketchId`) とスタジオ (`/api/admin/reports/studios/:studioId`)
 * の 2 つの送り先が、ここを同じ手順で通す。
 *
 * 出どころを確かめ (`rejectForeignOrigin`)、管理者でなければ本文の無い 404 (`/admin` と
 * 同じく「ここに何かある」と教えない)。`action=hide|restore` を読んで処分を書き、その
 * 対象の未処理の通報を片付けて、303 で `/admin/reports` へ戻す。クライアントの JS は
 * 使わない (ADR 0034)。
 */

import { env } from "cloudflare:workers";

import { currentAdmin } from "../admin/access";
import { jsonError, rejectForeignOrigin } from "../http/api";

import {
  isModerationAction,
  moderationHoldFor,
  type ReportTarget,
} from "./report";
import { decideModeration } from "./store";

/** 処分の後に戻る先。 */
export const REPORTS_PAGE = "/admin/reports";

function notFound(): Response {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });
}

/** 処分の操作を 1 件受ける。`isId` は ID の形の足切り (存在の確認ではない)。 */
export async function handleModerationAction(
  request: Request,
  url: URL,
  target: ReportTarget,
  targetId: string,
  isId: (value: string) => boolean
): Promise<Response> {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const now = Date.now();
  if ((await currentAdmin(request, now)) === null) return notFound();

  if (!isId(targetId)) return notFound();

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
    !(await decideModeration(
      env.DB,
      target,
      targetId,
      moderationHoldFor(action),
      now
    ))
  ) {
    return notFound();
  }
  return new Response(null, {
    status: 303,
    headers: { Location: REPORTS_PAGE, "Cache-Control": "no-store" },
  });
}
