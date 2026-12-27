/**
 * Cast で作品を選んだときと、映している間の確認 (#1213・#1443)。中身は返さない。開始の直前には
 * `perform` がもう一度確かめる。`?collection=` があれば、そのコレクションでまだ映す作品かも見る。
 */

import type { APIRoute } from "astro";

import { COLLECTION_PARAM } from "../../../../../lib/cast/collection";
import { requireCollectionEntry } from "../../../../../lib/cast/collection-works";
import { requirePerformableWork } from "../../../../../lib/cast/work-access";

export const prerender = false;

export const GET: APIRoute = async ({ params, request, url }) => {
  const found = await requirePerformableWork(request, params.id ?? "");
  if ("response" in found) return found.response;
  const { session, sketch, work } = found;
  const ref = url.searchParams.get(COLLECTION_PARAM);
  if (ref !== null) {
    const listed = await requireCollectionEntry(
      request,
      session,
      ref,
      sketch.id
    );
    if ("response" in listed) return listed.response;
  }
  return Response.json(
    { work },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
