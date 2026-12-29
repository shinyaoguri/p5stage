/**
 * 古い版の一覧 (#701 / ADR 0109 決定 3・6)。
 *
 * `GET /api/sketches/:id/revisions?before=<sha>&limit=<n>` →
 * `{ revisions: [{ revision, createdAt, source }], more }` (新しい順、`before` より古いもの。
 * `source` は `copy` (p5stage のコピー) か `gist` (作者の Gist — 時刻はコミット時刻)。編集の回の
 * 終わりの版には `sessionEnd: true`、作者のメモのある版には `note` が付く)。
 *
 * 作品ページのシークバーが左端の先を取りに来る (#702)。台帳の窓 (最新 N 版) の中は台帳から、
 * その先は作者の Gist の一覧から並べる (`lib/sketches/older-revisions.ts`)。
 * 応答に Gist の場所は入れない (ADR 0065) — 返すのは SHA と時刻だけ。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError } from "../../../../../lib/http/api";
import { liveAccess, liveSeenBy } from "../../../../../lib/live/release";
import { revisionNotesOffered } from "../../../../../lib/release/access";
import { isSketchId } from "../../../../../lib/sketches/id";
import {
  defaultOlderRevisionsDeps,
  listOlderRevisions,
} from "../../../../../lib/sketches/older-revisions";
import {
  isRevisionSha,
  listableGistId,
  OLDER_REVISIONS_PAGE_LIMIT,
} from "../../../../../lib/sketches/revision-view";
import { notesOf } from "../../../../../lib/sketches/revision-notes";
import { sessionEnds } from "../../../../../lib/sketches/session-ends";
import { getSketch } from "../../../../../lib/sketches/store";

export const prerender = false;

/** 作品が無い・値の形が違う。どちらも区別しない (存在を漏らさない)。 */
function notFound(): Response {
  return jsonError(404, "not_found", "履歴が見つかりません");
}

/** `limit` を読む。無ければ上限、範囲の外は null。 */
function parseLimit(value: string | null): number | null {
  if (value === null) return OLDER_REVISIONS_PAGE_LIMIT;
  if (!/^[0-9]{1,3}$/.test(value)) return null;
  const limit = Number(value);
  return limit >= 1 && limit <= OLDER_REVISIONS_PAGE_LIMIT ? limit : null;
}

export const GET: APIRoute = async ({ params, url, request }) => {
  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  const before = url.searchParams.get("before");
  if (before !== null && !isRevisionSha(before)) return notFound();
  const limit = parseLimit(url.searchParams.get("limit"));
  if (limit === null) return notFound();

  const stored = await getSketch(env.DB, id);
  if (stored === null) return notFound();
  // ライブ中は編集の回の途中の版まで並ぶ。ライブを提供していない相手には並べない (#1182)。
  const sketch = await liveSeenBy(request, stored);

  // 履歴を持てない状態 (Gist が付いていない) では並べない (作品ページと同じ判断)。
  const gistId = listableGistId(sketch);
  if (gistId === null) return notFound();

  const list = await listOlderRevisions(
    defaultOlderRevisionsDeps(),
    sketch,
    gistId,
    before,
    limit
  );
  if (list.kind === "unavailable") {
    return jsonError(503, "revision_unavailable", "今はこの版を開けません");
  }

  const listed = list.entries.map((entry) => entry.revision);
  const [ends, notes] = await Promise.all([
    sessionEnds(env.DB, sketch.id, listed),
    revisionNotesOffered(request)
      ? notesOf(env.DB, gistId, listed)
      : new Map<string, string>(),
  ]);
  return Response.json(
    {
      revisions: list.entries.map((entry) => ({
        revision: entry.revision,
        createdAt: entry.createdAt,
        source: entry.source,
        ...(ends.has(entry.revision) ? { sessionEnd: true } : {}),
        ...(notes.has(entry.revision)
          ? { note: notes.get(entry.revision) }
          : {}),
      })),
      more: list.more,
    },
    {
      headers: {
        // 窓は保存のたびに動くので長くは持たせない。限定公開は共有キャッシュに載せない
        // (ADR 0011)。未ログインの人にライブを見せない環境では、人によって並ぶ版が変わるので載せない。
        "Cache-Control":
          sketch.visibility === "public" && liveAccess(request, null).view
            ? "public, max-age=60"
            : "private, no-store",
      },
    }
  );
};
