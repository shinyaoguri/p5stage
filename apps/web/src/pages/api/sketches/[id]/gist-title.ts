/**
 * Gist の見出し (タイトルファイル) を、D1 の今の作品名と AI の関与の申告に揃える
 * (#303 / ADR 0046 / ADR 0071)。
 *
 * - `POST` (本文なし) — `{ revision, committedAt }` を返す (`revision` は書いた後の Gist の版。
 *   Gist がまだ無ければ null。`committedAt` はその版ができた時刻で、エディタが保存の応答と
 *   どちらが新しい版かを比べる — #778)
 *
 * エディタは作品名を書き戻した (`PATCH /api/sketches/:id`) 後にここを呼ぶ。メタデータの
 * PATCH に混ぜないのは、こちらが **Gist に書く** エンドポイントだから (`license.ts` と
 * 同じ理由 — どの項目を送ったかで GitHub へ行くかどうかが変わるエンドポイントに
 * しない)。名前そのものは D1 の値を使い、本文では受け取らない。名前の正本は D1 で、
 * ここはそのコピーを作るだけ。
 *
 * 書けるのは作者本人だけ。他人の作品・無い作品・削除した作品は同じ 404。Gist が消えて
 * 凍結した作品 (ADR 0026) は 409。
 *
 * **配信の版は進めない** (`publishRevision` を呼ばない)。タイトルファイルは配信用のコピーに
 * 載らない (`parseGistContent` が外す)。`license.ts` と同じく、配信の再検証が中身の同じ版を
 * 1 つ載せるだけ。
 *
 * Gist へ後から送る作品 (#1014) は PATCH しない (送り手の先端の条件が崩れる)。最後の版の
 * ファイルに今のタイトルファイルを付けた版を 1 つ控えに積む。PATCH の経路でも作品名の変更は
 * Gist に版を 1 つ作るので、版が増えることは同じ。こちらは配信の版も進める (再検証が Gist を
 * 読まないため)。
 */

import { refuseUnsupported } from "../../../../lib/release/required-feature";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { GistError } from "../../../../lib/github/gist";
import { fromGistError } from "../../../../lib/github/gist-http";
import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
  requireTermsAccepted,
} from "../../../../lib/http/api";
import { lastRevision } from "../../../../lib/sketches/gist-outbox";
import { licenseTextFor } from "../../../../lib/sketches/license-sync";
import {
  chooseSaveRoute,
  commitPushedRevisions,
} from "../../../../lib/sketches/push-save-flow";
import { getRevision } from "../../../../lib/sketches/revision-store";
import type { Sketch } from "../../../../lib/sketches/sketch";
import { githubOrigins } from "../../../../lib/session/context";
import { writeGistTitle } from "../../../../lib/sketches/gist-title";
import { isSketchId } from "../../../../lib/sketches/id";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

/** 控えに積むときに、別の保存と同時になったらやり直す回数。 */
const PUSH_TITLE_ATTEMPTS = 3;

/** 作品名を、最後の版に今のタイトルファイルを付けた版として控えに積む (#1014)。 */
async function titleByPush(
  sketch: Sketch,
  gistId: string,
  authorLogin: string,
  origin: string
): Promise<Response> {
  const unavailable = () =>
    jsonError(
      503,
      "save_unavailable",
      "Gist の見出しを更新できませんでした。少し時間をおいて保存し直してください"
    );
  for (let attempt = 0; attempt < PUSH_TITLE_ATTEMPTS; attempt += 1) {
    const base = await lastRevision(env.DB, gistId);
    const files =
      base === null
        ? null
        : await getRevision({ db: env.DB, bucket: env.CONTENT }, gistId, base);
    if (base === null || files === null) return unavailable();
    let result;
    try {
      result = await commitPushedRevisions({
        sketch,
        gistId,
        authorLogin,
        runs: [
          {
            files,
            license: await licenseTextFor(
              env.DB,
              origin,
              sketch,
              authorLogin,
              files
            ),
          },
        ],
        baseRevision: base,
        // 作品名の変更は作者の明示の保存ではない。間隔どおりに送る。
        urgent: false,
      });
    } catch (error) {
      console.error("作品名の版を控えに積めませんでした", sketch.id, error);
      return unavailable();
    }
    // エディタの保存が先に版を足した。その上に積み直す。
    if (result.kind === "conflict") continue;
    if (result.kind === "kept_conflict") {
      // 最後の版のコピーには残すファイルが載らないので、ここへは来ない。
      console.error("作品名の版が残すファイルと重なりました", sketch.id);
      return unavailable();
    }
    return Response.json(
      { revision: result.revision, committedAt: result.committedAt },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  return unavailable();
}

export const POST: APIRoute = async ({ request, url, params }) => {
  // 状態を変えるので、書き込み系のエンドポイントと同じ守りを通す (ADR 0008)。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  // 外へ出ていく Gist に書くので、保存と同じく今の版の規約への同意を求める (ADR 0045)。
  const terms = await requireTermsAccepted(auth.session);
  if ("response" in terms) return terms.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;
  if (sketch.gistDeletedAt !== null) {
    return jsonError(
      409,
      "gist_deleted",
      "GitHub 上で Gist が削除されたため、この作品はもう編集できません"
    );
  }

  // Gist がまだ無ければ書くものが無い。初回保存が今の名前で作る。
  if (sketch.gistId === null) {
    return Response.json(
      { revision: null },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const route = await chooseSaveRoute(
      sketch,
      sketch.gistId,
      githubOrigins().api,
      auth.session.token,
      null
    );
    if (route.kind === "push") {
      return await titleByPush(
        sketch,
        sketch.gistId,
        auth.session.user.login,
        url.origin
      );
    }
    const written = await writeGistTitle({
      ownerId: sketch.ownerId,
      sketchId: sketch.id,
      apiOrigin: githubOrigins().api,
      token: auth.session.token,
      gistId: sketch.gistId,
      title: sketch.title,
      aiInvolvement: sketch.aiInvolvement,
    });
    return Response.json(
      { revision: written.revision, committedAt: written.committedAt },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    // 404 でも凍結はしない (確かめ直して凍らせるのは保存のエンドポイントの役目 — ADR 0026)。
    if (error instanceof GistError) return fromGistError(error);
    throw error;
  }
};
