/**
 * 本人のエディタ全体に当てるスケッチを読む (#491 / ADR 0491)。
 *
 * 「backstage」という名前の作品の ID (`sketchId`) と、その `editor.css`・`editor.js` の中身 (`files`) を返す。
 * `userId` は、端末に残した確認の記録がこの人のものかを確かめるのに使う。エディタを開くたびに引くので、
 * ログインしていなければ誤りにせず null を返す。
 */

import type { APIRoute } from "astro";

import { jsonError, requireSession } from "../../../../lib/http/api";
import { editorCustomizationOffered } from "../../../../lib/release/access";
import { loadBackstage } from "../../../../lib/users/editor-sketch";

export const prerender = false;

const PRIVATE = { "Cache-Control": "private, no-store" };

export const GET: APIRoute = async ({ request }) => {
  if (!editorCustomizationOffered(request))
    return jsonError(404, "not_found", "見つかりません");
  const auth = await requireSession(request, Date.now());
  if ("response" in auth)
    return auth.response.status === 401
      ? Response.json(null, { headers: PRIVATE })
      : auth.response;
  const userId = auth.session.user.id;
  return Response.json(
    { userId, ...(await loadBackstage(userId)) },
    { headers: PRIVATE }
  );
};
