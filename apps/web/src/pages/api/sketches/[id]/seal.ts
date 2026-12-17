/**
 * 編集の回を区切る (#679 / ADR 0108)。エディタの出口 (「作品ページへ」) が、移る前に叩く。
 *
 * - `POST` — 作者の最新を作品の顔にする。区切る版が無ければ何もしない (冪等)
 *
 * 区切りは普段は同期チャネル (Durable Object) が打つ — 作者の接続が切れたとき。だが出口から
 * 作品ページへ移るときは、接続が切れる知らせと作品ページの要求が同時に走り、作品ページが
 * 区切りより先に描かれうる (最初の編集の回なら、作者自身に「まだ保存されていない」作品が
 * 出る)。出口を押すのは作者が「この回は終わり」と示した操作なので、移る前にここで区切る。
 *
 * 作者の最新がまだ Gist に届いていなければ、顔は進めずに「届いたら区切る」予約にする (#1017)。
 * 作品ページは届くまで前の顔のまま描かれる。
 *
 * 書けるのは**作者本人だけ**。他人の作品・無い作品は同じ 404 (存在を漏らさない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { notifyRevision } from "../../../../lib/live/notify";
import { wakeGistSync } from "../../../../lib/sketches/gist-sync-queue";
import { isSketchId } from "../../../../lib/sketches/id";
import { sealEdit } from "../../../../lib/sketches/seal";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const POST: APIRoute = async ({ request, url, params }) => {
  // 状態を変えるので、書き込み系のエンドポイントと同じ守りを通す (ADR 0008)。
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }

  const result = await sealEdit(env.DB, id, Date.now());
  // 開いている作品ページへ顔の版を流す (区切り済みの版なので全員へ)。
  if (result?.kind === "sealed") notifyRevision(id, result.revision, true);
  // 作者の最新がまだ Gist に無ければ、届いたら区切る予約になった (#1017)。送り手を急ぎで
  // 起こし、届いた時点で送り手が顔を流す。起こせなくても予約は残る (滞留の網が起こす)。
  if (result?.kind === "deferred") {
    try {
      await wakeGistSync(result.userId, true);
    } catch (error) {
      console.error("Gist への同期を起こせませんでした", result.userId, error);
    }
  }

  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
};
