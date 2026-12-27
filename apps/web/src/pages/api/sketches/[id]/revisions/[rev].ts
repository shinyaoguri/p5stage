/**
 * 1 つの版の中身だけを返す (Phase 4-2 / ADR 0017)。
 *
 * 4-1 (#73) が「中身だけを `immutable` で配る JSON のエンドポイントは、必要になる
 * 次の段階で作る」と予告した分。同期で新しい版を受けた閲覧側が、**ページ全体を読み直さずに**
 * 実行とコード表示を差し替えるのに要る。
 *
 * 解決は作品ページの `?rev=` と同じ `resolveRevisionContent` を通す。台帳にある版は
 * **台帳と R2 だけで閉じ、GitHub へは行かない** (ADR 0011 / 0016)。ここを配信の
 * 埋め合わせ経路に繋ぐと、存在しない版を並べた要求のたびに Gist API を叩く
 * エンドポイントになる。台帳に無い (N より古い) 版は、Gist の一覧に載っている SHA だけを
 * 作者の Gist から取る (#701 / ADR 0109 決定 3)。
 */

import { refuseUnsupported } from "../../../../../lib/release/required-feature";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError } from "../../../../../lib/http/api";
import { isSketchId } from "../../../../../lib/sketches/id";
import { isRevisionSha } from "../../../../../lib/sketches/revision-view";
import { getSketch } from "../../../../../lib/sketches/store";
import { viewableRevision } from "../../../../../lib/sketches/viewable-revision";

export const prerender = false;

/**
 * 見つからない。
 *
 * **「作品が無い」「他人のものだった」「その版を持っていない」を区別しない。**
 * 区別すると、当てずっぽうの ID や SHA を並べるだけで存在を確かめられる。
 */
function notFound(): Response {
  return jsonError(404, "not_found", "その版が見つかりません");
}

export const GET: APIRoute = async ({ params, request }) => {
  const id = params.id ?? "";
  const revision = params.rev ?? "";
  if (!isSketchId(id) || !isRevisionSha(revision)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null) return notFound();
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;

  const content = await viewableRevision(request, sketch, revision);
  // Gist から取る版が今は取れない。404 ではなく 503 で返し、閲覧側が「今は開けない」と
  // 言えるようにする。最新の中身を代わりに返さない (ADR 0016)。
  if (content.kind === "unavailable") {
    return jsonError(503, "revision_unavailable", "今はこの版を開けません");
  }
  // 伏せた版も、台帳に無い版と同じ 404 (版の存在を漏らさない)。
  if (content.kind === "missing") return notFound();

  return Response.json(
    { revision: content.revision, files: content.files },
    {
      headers: {
        // **不変なのは中身そのもの**なので、ここは長く持たせてよい (作品ページの
        // HTML と違ってタイトルも作者名も入らない — ADR 0016 で分けた話の続き)。
        // 限定公開だけは共有キャッシュに載せない (ADR 0011)。
        "Cache-Control":
          sketch.visibility === "public" && content.sealed
            ? "public, max-age=31536000, immutable"
            : "private, no-store",
      },
    }
  );
};
