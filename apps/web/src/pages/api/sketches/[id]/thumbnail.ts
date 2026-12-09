/**
 * サムネイルの受け取り (Phase 4-4 / ADR 0019)。
 *
 * 送ってくるのは**作者のエディタ**だけ。実行中の canvas を撮れるのは実行環境で、
 * それを本体まで運ぶ経路は `PreviewHost.capture()` しか無い (ADR 0007)。
 *
 * クォータには載せない。利用者が持ち込んだ素材ではなく、保存に付いてこちらが
 * 作らせた派生物なので、`user_blobs` の計上 (ADR 0003) の外に置く。
 */

import { MAX_THUMBNAIL_BYTES, THUMBNAIL_MIME } from "@p5stage/shared";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { matchesDeclaredType } from "../../../../lib/assets/sniff";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { readBodyLimited } from "../../../../lib/http/body";
import { isSketchId } from "../../../../lib/sketches/id";
import {
  getSketch,
  setThumbnailRevision,
} from "../../../../lib/sketches/store";
import {
  isThumbnailRejection,
  planThumbnailUpload,
  putThumbnail,
  readUploadLayout,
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
  const plan = planThumbnailUpload(
    sketch,
    auth.session.user.id,
    url.searchParams.get("rev"),
    request.headers.get("Content-Type")
  );
  if (isThumbnailRejection(plan)) {
    return jsonError(plan.status, plan.code, plan.message);
  }
  // 撮ったときの見え方 (ADR 0040)。サムネイルと同じ文で台帳に書く。
  const layout = readUploadLayout(url.searchParams.get("layout"));
  if (isThumbnailRejection(layout)) {
    return jsonError(layout.status, layout.code, layout.message);
  }

  // 既にその版のサムネイルがある。撮り直しても中身は変わらないので、書かずに終わる。
  if (sketch.thumbnailRevision === plan.revision) {
    return privateJson({ status: "stored", revision: plan.revision }, 200);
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

  // R2 が先。台帳だけ進むと、指している画像が無い状態 (壊れた og:image) になる。
  await putThumbnail(env.CONTENT, plan.sketchId, plan.revision, bytes);
  const recorded = await setThumbnailRevision(
    env.DB,
    sketch.id,
    auth.session.user.id,
    plan.revision,
    layout.layout
  );

  // 確かめてから書くまでの間に、別のタブの保存が版を進めていた (#215) か、凍結が
  // 着地した (#248)。持ち主は上で確かめてあり変わらないので、書けなかった理由はこの二つ。
  //
  // 答えは上の版の食い違いと同じ 409 `stale_revision`。送った側から見れば
  // 「確かめた時点で既に進んでいた」のと区別する意味が無く、どちらも次の保存が
  // 撮り直す (`thumbnail-uploader.ts`)。凍結した作品はそもそも保存できないので、
  // 凍結を別の code で言い分けても送った側の次の手は変わらない。2xx にすると、
  // 作品の顔にならなかった画像を「置けた」と答えることになる。
  //
  // R2 に置いた画像は消さない。保存の経路では消さない決まりで (ADR 0036)、どこからも
  // 指されない古い版の画像として回収の規則に乗る — 後から上がった画像が現れてから
  // 猶予を過ぎれば消える。
  if (!recorded) {
    return jsonError(
      STALE_REVISION.status,
      STALE_REVISION.code,
      STALE_REVISION.message
    );
  }

  return privateJson({ status: "stored", revision: plan.revision }, 201);
};
