/**
 * 動くサムネイルの受け取り (#268 / ADR 0042、登録式は ADR 0134)。
 *
 * 静止画の受け取り (`thumbnail.ts`) と同じ作法で、形式を **MP4 か WebM** に絞る。送って
 * くるのは作者のエディタだけ — 撮影モードの長押しで撮った動き (公開範囲を問わない) と、
 * 公開作品で動画がまだ無いときに保存の着地で自動で撮った最初の 1 本 (`?auto=1`)。
 * 識別子はここで作る。クォータには載せない (静止画と同じく、こちらが作らせた派生物 —
 * ADR 0019 決定 4)。
 */

import { MAX_MOTION_BYTES, thumbnailMark } from "@p5stage/shared";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { matchesMotionType } from "../../../../lib/assets/sniff";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { readBodyLimited } from "../../../../lib/http/body";
import { checkDailyLimit } from "../../../../lib/limits/response";
import { isSketchId } from "../../../../lib/sketches/id";
import {
  getSketch,
  retireThumbnailKey,
  setMotionThumbnail,
} from "../../../../lib/sketches/store";
import {
  isThumbnailRejection,
  motionKey,
  planMotionUpload,
  putMotion,
  STALE_REVISION,
} from "../../../../lib/sketches/thumbnail";
import { retirementDueAt } from "../../../../lib/sketches/thumbnail-retirement-plan";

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

  const now = Date.now();
  const auto = url.searchParams.get("auto") === "1";
  // 置いてよいかの判断は純ロジックに寄せる (D1 も R2 も見ない)。識別子の撮影の印はここで作る。
  const plan = planMotionUpload(
    sketch,
    auth.session.user.id,
    url.searchParams.get("rev"),
    request.headers.get("Content-Type"),
    thumbnailMark(now, Math.random()),
    auto
  );
  if (isThumbnailRejection(plan)) {
    return jsonError(plan.status, plan.code, plan.message);
  }

  // 自動の 1 本なのに、既に動画がある。作者の選んだ動きを自動の 1 本で上書きしない。
  if (auto && sketch.motionThumbnail !== null) {
    return privateJson({ status: "kept" }, 200);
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

  // 差し替えた前の画像は猶予の間残るので、1 日に送る量で縛る (ADR 1283)。
  const limited = await checkDailyLimit(
    env.DB,
    auth.session.user.id,
    "upload",
    bytes.byteLength,
    now
  );
  if (limited !== null) return limited;

  // 設定は E2E 専用で `wrangler.jsonc` に無い (`thumbnail-gc.ts` と同じ読み方)。
  const retireAt = retirementDueAt(
    now,
    (env as unknown as Record<string, string | undefined>)
      .THUMBNAIL_GC_GRACE_HOURS
  );

  // R2 が先。台帳だけ進むと、指している動画が無い状態になる。外れた前の 1 本は台帳と
  // 同じ batch で差し替えの予定表に積む (ADR 0134)。
  await putMotion(env.CONTENT, plan.sketchId, plan.ref, bytes);
  const recorded = await setMotionThumbnail(
    env.DB,
    sketch.id,
    auth.session.user.id,
    plan.ref,
    { retireAt, onlyIfEmpty: auto }
  );

  // 確かめてから書くまでの間に版が進んだか、凍結された (#248)。自動の 1 本なら、限定公開へ
  // 変えられたか、その間に動画ができていた。静止画と同じ 409 で答え、置いた動画は差し替えの
  // 予定表に積む (受け取りの経路では消さない — ADR 0036 / ADR 0134)。
  if (!recorded) {
    await retireThumbnailKey(
      env.DB,
      motionKey(plan.sketchId, plan.ref),
      plan.sketchId,
      retireAt
    );
    return jsonError(
      STALE_REVISION.status,
      STALE_REVISION.code,
      STALE_REVISION.message
    );
  }

  return privateJson(
    { status: "stored", revision: plan.revision, motion: plan.ref.revision },
    201
  );
};
