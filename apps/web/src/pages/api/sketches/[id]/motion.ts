/**
 * 動くサムネイルの受け取り (#268 / ADR 0042)。
 *
 * 静止画の受け取り (`thumbnail.ts`) と同じ作法で、条件を 2 つ足す — **公開作品だけ**、
 * 形式は **MP4 か WebM**。送ってくるのは作者のエディタだけ (`MotionUploader`)。
 * クォータには載せない (静止画と同じく、こちらが作らせた派生物 — ADR 0019 決定 4)。
 */

import { MAX_MOTION_BYTES } from "@p5stage/shared";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { matchesMotionType } from "../../../../lib/assets/sniff";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { readBodyLimited } from "../../../../lib/http/body";
import { isSketchId } from "../../../../lib/sketches/id";
import { getSketch, setMotionThumbnail } from "../../../../lib/sketches/store";
import {
  isThumbnailRejection,
  planMotionUpload,
  putMotion,
  STALE_REVISION,
} from "../../../../lib/sketches/thumbnail";

export const prerender = false;

/** 人によって答えが変わるエンドポイントなので、共有キャッシュに載せない。 */
function privateJson(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const POST: APIRoute = async ({ request, params, url }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  const sketch = isSketchId(id) ? await getSketch(env.DB, id) : null;
  if (sketch === null) {
    return jsonError(404, "not_found", "作品が見つかりません");
  }

  // 置いてよいかの判断は純ロジックに寄せる (D1 も R2 も見ない)。
  const plan = planMotionUpload(
    sketch,
    auth.session.user.id,
    url.searchParams.get("rev"),
    request.headers.get("Content-Type")
  );
  if (isThumbnailRejection(plan)) {
    return jsonError(plan.status, plan.code, plan.message);
  }

  // 既にその版の動画がある。撮り直しても版の姿は同じなので、書かずに終わる。
  if (sketch.motionThumbnail?.revision === plan.ref.revision) {
    return privateJson({ status: "stored", revision: plan.ref.revision }, 200);
  }

  const bytes = await readBodyLimited(request, MAX_MOTION_BYTES);
  if (bytes === null) {
    return jsonError(413, "too_large", "動くサムネイルが大きすぎます");
  }
  if (bytes.byteLength === 0) {
    return jsonError(400, "empty", "動くサムネイルが空です");
  }
  // 申告どおりの形式か。配信は `nosniff` で申告どおりに配る (静止画と同じ作法)。
  if (!matchesMotionType(plan.ref.mime, bytes)) {
    return jsonError(400, "invalid_video", `${plan.ref.mime} として読めません`);
  }

  // R2 が先。台帳だけ進むと、指している動画が無い状態になる。
  await putMotion(env.CONTENT, plan.sketchId, plan.ref, bytes);
  const recorded = await setMotionThumbnail(
    env.DB,
    sketch.id,
    auth.session.user.id,
    plan.ref
  );

  // 確かめてから書くまでの間に版が進んだか、限定公開へ変えられたか、凍結された (#248)。どちらも送った側の
  // 次の手は同じ (次の保存で撮り直す) なので、静止画と同じ 409 で答える。R2 に置いた
  // 動画は消さず、古い版の回収 (ADR 0036) に任せる。
  if (!recorded) {
    return jsonError(
      STALE_REVISION.status,
      STALE_REVISION.code,
      STALE_REVISION.message
    );
  }

  return privateJson({ status: "stored", revision: plan.ref.revision }, 201);
};
