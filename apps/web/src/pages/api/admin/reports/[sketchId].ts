/**
 * 運営が通報された作品を一覧から外す・戻す (#451 / ADR 0085 の決定 4)。
 *
 * `POST` — `/admin/reports` のフォームから送る (`action=hide|restore`)。手順 (出どころ・
 * 管理者の確認・処分を書いて通報を片付け、303 で戻す) は `handleModerationAction`。
 * 管理者でなければ本文の無い 404。
 */

import type { APIRoute } from "astro";

import { handleModerationAction } from "../../../../lib/moderation/admin-action";
import { isSketchId } from "../../../../lib/sketches/id";

export const prerender = false;

export const POST: APIRoute = ({ params, request, url }) =>
  handleModerationAction(
    request,
    url,
    "sketch",
    params.sketchId ?? "",
    isSketchId
  );
