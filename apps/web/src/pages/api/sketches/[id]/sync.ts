/**
 * Gist へ後から送る作品の、同期の様子 (#1041 / ADR 0153)。
 *
 * - `GET ?revision=<SHA>` — `{ sync, delivered }`。`sync` は保存の応答と同じ形
 *   (`SyncView`: 未同期の版の数・止めた理由・トークンを断られて送れずにいるか)。同期していない
 *   作品 (PATCH の経路・まだ Gist が無い・凍結した) は null。`delivered` は `revision` の版が
 *   もう Gist に届いたか (控えに無いか)。`revision` を渡さない・形の違う値なら返さない
 *
 * **エディタが、未同期の版が残る間に間を空けて引くだけのエンドポイント。** 保存の応答にも
 * 同じ `sync` が載るが、応答は送り手が送る前に返る。最後の保存の後に同期が止まった・トークンを
 * 断られたことを、次の保存を待たずに作者へ知らせるために要る。
 *
 * 今のエディタは `revision` を渡さない (届いたことは作者に言わない — #1188)。`delivered` は
 * 更新の前から開いたままのエディタのために残す (ADR 0158。外すのは後の PR)。
 *
 * 読めるのは**作者本人だけ**。他人の作品・無い作品は同じ 404 (存在を漏らさない)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isGitSha } from "../../../../lib/github/git-objects";
import { jsonError, requireSession } from "../../../../lib/http/api";
import { isPendingRevision } from "../../../../lib/sketches/gist-outbox";
import { findReplacement } from "../../../../lib/sketches/revision-aliases";
import { isSketchId } from "../../../../lib/sketches/id";
import { readSyncView } from "../../../../lib/sketches/push-save-flow";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

/** 見つからない。**他人のものだった場合もこれを返す** (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

function noStore(body: unknown): Response {
  return Response.json(body, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const GET: APIRoute = async ({ request, params, url }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const sketch = await getSketch(env.DB, id);
  if (sketch === null || sketch.ownerId !== auth.session.user.id) {
    return notFound();
  }
  if (sketch.gistId === null || sketch.gistDeletedAt !== null) {
    return noStore({ sync: null });
  }

  const sync = await readSyncView(sketch.ownerId, sketch.gistId);
  const revision = url.searchParams.get("revision") ?? "";
  if (sync === null || !isGitSha(revision)) return noStore({ sync });
  // 控えに無ければ届いている。控えの版が消えるのは、届いたとき (`completeSync`) と、外部編集の
  // 上へ付け直したとき (#1183)。付け直した版は、付け直した後の版が届いたかを見る。
  const latest =
    (await findReplacement(env.DB, sketch.gistId, revision)) ?? revision;
  return noStore({
    sync,
    delivered: !(await isPendingRevision(env.DB, sketch.gistId, latest)),
  });
};
