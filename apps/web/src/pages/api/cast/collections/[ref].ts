/**
 * Cast で順に映すコレクションの作品 (#1437 / ADR 1437)。並びと見える範囲は、コレクションの
 * ページと同じ。中身は、映す直前に `works/:id/perform` が渡す。
 *
 * PUT は、作品ごとのマッピングと大きさの合わせ方を変える (#1439 / ADR 1439)。主催だけ。本文は
 * `ShowingChange`。答えは GET と同じ。
 */

import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import {
  castCollection,
  collectionMissing,
  openCastCollection,
  parseShowings,
} from "../../../../lib/cast/collection-works";
import {
  mappingResponse,
  requireCastUser,
} from "../../../../lib/cast/mapping-access";
import { jsonError, readJsonBody } from "../../../../lib/http/api";
import { studioUnavailable } from "../../../../lib/studios/release";
import { setEntryShowings } from "../../../../lib/studios/store";

export const prerender = false;

export const GET: APIRoute = async ({ params, request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const opened = await openCastCollection(
    request,
    user.session,
    params.ref ?? ""
  );
  return opened === null
    ? collectionMissing()
    : mappingResponse(await castCollection(opened, user.userId));
};

export const PUT: APIRoute = async ({ params, request, url }) => {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user.response;
  const closed = studioUnavailable(request, user.session, "studio.host");
  if (closed !== null) return closed;
  const ref = params.ref ?? "";
  const opened = await openCastCollection(request, user.session, ref);
  if (opened === null || opened.role !== "host") return collectionMissing();
  const read = await readJsonBody(request);
  if ("response" in read) return read.response;
  const showings = parseShowings(read.body);
  if (
    showings === null ||
    !(await setEntryShowings(
      env.DB,
      opened.studioId,
      opened.collectionId,
      user.userId,
      showings
    ))
  )
    return jsonError(
      400,
      "invalid_input",
      "このコレクションでは使えないマッピングか、無くなった作品です"
    );
  const changed = await openCastCollection(request, user.session, ref);
  return changed === null
    ? collectionMissing()
    : mappingResponse(await castCollection(changed, user.userId));
};
