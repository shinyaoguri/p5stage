/**
 * 上演の開始・作品の差し替えの直前の確認 (#1213 / ADR 0081 の追記・1109)。
 *
 * 選んだ後に限定公開へ変わった作品や、段階を戻した環境を、映し始める前にここで断る。通れば
 * 映す中身を返す。`?collection=` があれば、そのコレクションに出された版を映す (#1437)。断られた Cast の画面は、今の映像を続ける。何も書き込まない。
 */

import { assetUrlsForFiles, type SketchFiles } from "@p5stage/shared";
import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";

import { assetsOrigin } from "../../../../../lib/assets/delivery-origin";
import { COLLECTION_PARAM } from "../../../../../lib/cast/collection";
import { openCastCollection } from "../../../../../lib/cast/collection-works";
import {
  requirePerformableWork,
  type CastWork,
} from "../../../../../lib/cast/work-access";
import { jsonError, rejectForeignOrigin } from "../../../../../lib/http/api";
import { refuseUnsupported } from "../../../../../lib/release/required-feature";
import { resolveSketchContent } from "../../../../../lib/sketches/delivery";
import { getRevision } from "../../../../../lib/sketches/revision-store";
import { latestAsFace } from "../../../../../lib/sketches/sketch";

export const prerender = false;

export const POST: APIRoute = async ({ params, request, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const found = await requirePerformableWork(request, params.id ?? "");
  if ("response" in found) return found.response;
  const { session, sketch, work } = found;

  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;

  const ref = url.searchParams.get(COLLECTION_PARAM);
  if (ref !== null) {
    const opened = await openCastCollection(request, session, ref);
    const entry = opened?.entries.find(
      ({ entry }) => entry.sketchId === sketch.id
    )?.entry;
    // 開いた後に取り下げられた。無い作品と同じ符号にして、画面が次へ進めるようにする。
    if (entry === undefined) {
      return jsonError(
        404,
        "work_unavailable",
        "この作品は、もうコレクションにありません"
      );
    }
    const files =
      sketch.gistId === null
        ? null
        : await getRevision(
            { db: env.DB, bucket: env.CONTENT },
            sketch.gistId,
            entry.addedRevision
          );
    if (files === null) {
      return jsonError(409, "work_not_ready", "出された版を読み出せません");
    }
    return program(work, entry.addedRevision, files);
  }

  // 自作は最新、他人の作品は作者以外に見せる版 (作品の顔) を映す (ADR 0108・0119)。
  const content = await resolveSketchContent(
    work.own ? latestAsFace(sketch) : sketch,
    Date.now(),
    sketch.publishedRevision
  );
  if (content.kind !== "ready") {
    return content.kind === "unavailable"
      ? jsonError(503, "work_not_ready", content.reason)
      : jsonError(409, "work_not_ready", "映せる中身がまだありません");
  }
  return program(work, content.revision, content.files);
};

function program(
  work: CastWork,
  revision: string,
  files: SketchFiles
): Response {
  return Response.json(
    { work, revision, files, assets: assetUrlsForFiles(files, assetsOrigin()) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
