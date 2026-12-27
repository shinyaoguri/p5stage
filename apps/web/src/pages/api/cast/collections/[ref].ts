/**
 * Cast で順に映すコレクションの作品 (#1437 / ADR 1437)。並びと見える範囲は、コレクションの
 * ページと同じ。中身は、映す直前に `works/:id/perform` が渡す。
 */

import type { APIRoute } from "astro";

import {
  castCollection,
  collectionMissing,
  openCastCollection,
} from "../../../../lib/cast/collection-works";
import { requireCastSession } from "../../../../lib/cast/work-access";

export const prerender = false;

export const GET: APIRoute = async ({ params, request }) => {
  const auth = await requireCastSession(request);
  if ("response" in auth) return auth.response;
  const opened = await openCastCollection(
    request,
    auth.session,
    params.ref ?? ""
  );
  if (opened === null) return collectionMissing();
  return Response.json(castCollection(opened, auth.session.user.id), {
    headers: { "Cache-Control": "private, no-store" },
  });
};
