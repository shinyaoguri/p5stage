/**
 * サムネイルの受け取り (Phase 4-4 / ADR 0019、登録式は ADR 0134)。
 *
 * 送ってくるのは**作者のエディタ**だけ。実行中の canvas を撮れるのは実行環境で、
 * それを本体まで運ぶ経路は `PreviewHost.capture()` しか無い (ADR 0007)。
 *
 * 来るのは 2 通り。作者が撮影モードで撮った 1 枚 (今の 1 枚を差し替える) と、サムネイルが
 * まだ無い作品の保存の着地で自動で撮った最初の 1 枚 (`?auto=1`。既に 1 枚あれば書かない)。
 * どちらも置く 1 枚の識別子 (`<revision>~<撮影の印>`) は**ここで作る** — 同じ版で撮り直しても
 * 別のキーになり、書いた画像は変わらない。
 *
 * クォータには載せない。利用者が持ち込んだ素材ではなく、保存に付いてこちらが
 * 作らせた派生物なので、`user_blobs` の計上 (ADR 0003) の外に置く。
 */

import {
  MAX_THUMBNAIL_BYTES,
  THUMBNAIL_MIME,
  thumbnailMark,
} from "@p5stage/shared";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { matchesDeclaredType } from "../../../../lib/assets/sniff";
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
  setThumbnailRevision,
} from "../../../../lib/sketches/store";
import {
  isThumbnailRejection,
  planThumbnailUpload,
  putThumbnail,
  readUploadLayout,
  STALE_REVISION,
  thumbnailKey,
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
  // 置いてよいかの判断は純ロジックに寄せる (D1 も R2 も見ない)。識別子の撮影の印はここで作る。
  const plan = planThumbnailUpload(
    sketch,
    auth.session.user.id,
    url.searchParams.get("rev"),
    request.headers.get("Content-Type"),
    thumbnailMark(now, Math.random())
  );
  if (isThumbnailRejection(plan)) {
    return jsonError(plan.status, plan.code, plan.message);
  }
  // 撮ったときの見え方 (ADR 0040)。サムネイルと同じ文で台帳に書く。
  const layout = readUploadLayout(url.searchParams.get("layout"));
  if (isThumbnailRejection(layout)) {
    return jsonError(layout.status, layout.code, layout.message);
  }

  // 自動の 1 枚 (最初の 1 枚) なのに、既に今の 1 枚がある (別のタブで登録した・撮れた)。
  // 作者の選んだ 1 枚を自動の 1 枚で上書きしない。今の 1 枚を返し、エディタの知る値を合わせる。
  const auto = url.searchParams.get("auto") === "1";
  if (auto && sketch.thumbnailRevision !== null) {
    return privateJson(
      { status: "kept", thumbnail: sketch.thumbnailRevision },
      200
    );
  }

  const bytes = await readBodyLimited(request, MAX_THUMBNAIL_BYTES);
  if (bytes === null) {
    return jsonError(413, "too_large", "サムネイルが大きすぎます");
  }
  if (bytes.byteLength === 0) {
    return jsonError(400, "empty", "サムネイルが空です");
  }
  // 申告どおりの形式か。配信側は `nosniff` を付けて申告どおりに配るので、
  // 「png として配るのに png ではない」を受け取りの時点で止める (3-1 と同じ作法)。
  if (!matchesDeclaredType(THUMBNAIL_MIME, bytes)) {
    return jsonError(400, "invalid_image", "PNG として読めません");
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

  // R2 が先。台帳だけ進むと、指している画像が無い状態 (壊れた og:image) になる。
  // 外れた前の 1 枚は、台帳と同じ batch で差し替えの予定表に積む (ADR 0134)。
  await putThumbnail(env.CONTENT, plan.sketchId, plan.thumbnailId, bytes);
  const recorded = await setThumbnailRevision(
    env.DB,
    sketch.id,
    auth.session.user.id,
    plan.thumbnailId,
    layout.layout,
    { retireAt, onlyIfEmpty: auto }
  );

  // 確かめてから書くまでの間に、別のタブの保存が版を進めていた (#215) か、凍結が
  // 着地した (#248)。自動の 1 枚なら、その間に今の 1 枚ができていた。持ち主は上で
  // 確かめてあり変わらないので、書けなかった理由はこのどれか。
  //
  // 答えは上の版の食い違いと同じ 409 `stale_revision`。送った側から見れば
  // 「確かめた時点で既に進んでいた」のと区別する意味が無い (作者が撮ったなら、知らせを
  // 見て撮り直す — `thumbnail-capture.ts`)。2xx にすると、作品の顔にならなかった画像を
  // 「置けた」と答えることになる。
  //
  // R2 に置いた画像はここでは消さない (受け取りの経路では消さない — ADR 0036)。どこからも
  // 指されない 1 枚として差し替えの予定表に積み、猶予の後に Cron が消す (ADR 0134)。
  if (!recorded) {
    await retireThumbnailKey(
      env.DB,
      thumbnailKey(plan.sketchId, plan.thumbnailId),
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
    { status: "stored", revision: plan.revision, thumbnail: plan.thumbnailId },
    201
  );
};
