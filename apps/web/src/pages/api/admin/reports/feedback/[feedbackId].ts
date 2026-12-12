/**
 * 運営が通報された感想を非表示にする・戻す (#535 / ADR 0120 決定 6)。
 *
 * `POST` — `/admin/reports` のフォームから送る (`action=hide|restore`)。`hide` は
 * `moderation_hold = 'hidden'` (書いた本人以外に本文を見せない)、`restore` は NULL。手順は
 * 作品・スタジオと同じ `handleModerationAction`。管理者でなければ本文の無い 404。
 */

import type { APIRoute } from "astro";

import { handleModerationAction } from "../../../../../lib/moderation/admin-action";
import { isStudioId } from "../../../../../lib/studios/id";

export const prerender = false;

// 感想の ID はスタジオの ID と同じ形 (`generateStudioId`)。
export const POST: APIRoute = ({ params, request, url }) =>
  handleModerationAction(
    request,
    url,
    "feedback",
    params.feedbackId ?? "",
    isStudioId
  );
