/**
 * 運営が通報された個人のコレクションを非表示にする・戻す (#1540 / ADR 0085 の追記)。手順は
 * 作品と同じ `handleModerationAction`。管理者でなければ本文の無い 404。
 */

import type { APIRoute } from "astro";

import { handleModerationAction } from "../../../../../lib/moderation/admin-action";
import { isStudioId } from "../../../../../lib/studios/id";

export const prerender = false;

export const POST: APIRoute = ({ params, request, url }) =>
  handleModerationAction(
    request,
    url,
    "collection",
    params.collectionId ?? "",
    isStudioId
  );
