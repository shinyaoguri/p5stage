/**
 * 運営が通報されたスタジオを制限する・戻す (#529 / ADR 0085 の追記)。
 *
 * `POST` — `/admin/reports` のフォームから送る (`action=hide|restore`)。`hide` は
 * `moderation_hold = 'hidden'` (一覧から外し、説明文を伏せ、新しい参加を止める。作品と所属は
 * 残す)、`restore` は NULL。手順は作品と同じ `handleModerationAction`。管理者でなければ
 * 本文の無い 404。
 */

import type { APIRoute } from "astro";

import { handleModerationAction } from "../../../../../lib/moderation/admin-action";
import { isStudioId } from "../../../../../lib/studios/id";

export const prerender = false;

export const POST: APIRoute = ({ params, request, url }) =>
  handleModerationAction(
    request,
    url,
    "studio",
    params.studioId ?? "",
    isStudioId
  );
