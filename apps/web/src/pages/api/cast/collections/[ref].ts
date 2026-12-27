/**
 * Cast で順に映すコレクションの作品 (#1437 / ADR 1437)。並びと見える範囲は、コレクションの
 * ページと同じ。中身は、映す直前に `works/:id/perform` が渡す。GET はログインしていない人にも
 * 答える (#1114)。
 *
 * PUT は、作品ごとのマッピングと大きさの合わせ方を変える (#1439 / ADR 1439)。主催だけ。本文は
 * `ShowingChange`。POST は、映して確かめたことを残す (#1113 / ADR 1113)。主催だけ。本文は
 * `RehearsalInput`。どちらも答えは GET と同じ。
 */

import type { APIContext, APIRoute } from "astro";
import { env } from "cloudflare:workers";

import {
  castCollection,
  collectionMissing,
  currentEntry,
  openCastCollection,
  parseShowings,
} from "../../../../lib/cast/collection-works";
import {
  mappingResponse,
  requireCastUser,
} from "../../../../lib/cast/mapping-access";
import {
  parseRehearsal,
  recordRehearsal,
} from "../../../../lib/cast/rehearsals";
import { requireCastViewer } from "../../../../lib/cast/work-access";
import { jsonError, readJsonBody } from "../../../../lib/http/api";
import { studioUnavailable } from "../../../../lib/studios/release";
import { setEntryShowings } from "../../../../lib/studios/store";

export const prerender = false;

export const GET: APIRoute = async ({ params, request }) => {
  const viewer = await requireCastViewer(request);
  if ("response" in viewer) return viewer.response;
  const { session } = viewer;
  const opened = await openCastCollection(request, session, params.ref ?? "");
  return opened === null
    ? collectionMissing()
    : mappingResponse(await castCollection(opened, session?.user.id ?? null));
};

/** 主催が開いているコレクションと、送られてきた本文。 */
async function openAsHost({ params, request, url }: APIContext) {
  const user = await requireCastUser(request, url);
  if ("response" in user) return user;
  const closed = studioUnavailable(request, user.session, "studio.host");
  if (closed !== null) return { response: closed };
  const ref = params.ref ?? "";
  const opened = await openCastCollection(request, user.session, ref);
  if (opened === null || opened.role !== "host")
    return { response: collectionMissing() };
  const read = await readJsonBody(request);
  if ("response" in read) return read;
  const answer = async () => {
    const changed = await openCastCollection(request, user.session, ref);
    return changed === null
      ? collectionMissing()
      : mappingResponse(await castCollection(changed, user.userId));
  };
  return { user, opened, read, answer };
}

export const PUT: APIRoute = async (context) => {
  const host = await openAsHost(context);
  if ("response" in host) return host.response;
  const { user, opened, read, answer } = host;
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
  return answer();
};

export const POST: APIRoute = async (context) => {
  const host = await openAsHost(context);
  if ("response" in host) return host.response;
  const { opened, read, answer } = host;
  const input = parseRehearsal(read.body);
  if (input === null)
    return jsonError(400, "invalid_input", "確かめた内容を読めません");
  const row = opened.entries.find(({ sketch }) => sketch.id === input.work);
  if (
    row === undefined ||
    opened.stageId === null ||
    !(await recordRehearsal(
      env.DB,
      opened.collectionId,
      opened.stageId,
      currentEntry(row),
      input
    ))
  )
    return jsonError(
      409,
      "rehearsal_changed",
      "映した後に、作品か映し方が変わっています。もう一度映して確かめてください"
    );
  return answer();
};
