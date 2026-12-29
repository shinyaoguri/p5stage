/**
 * スタジオに提出した版の印 (#915 / ADR 0915)。
 *
 * `GET /api/sketches/:id/submissions` → `{ submissions: [{ revision, title }] }`
 *
 * 作品ページの HTML は誰にも同じ (ADR 0011) なので、ログインしている人のシークバーが後から
 * 取りに来る。見る人が見られる提出だけを返し、見られないものがあることは知らせない
 * (`lib/studios/submission-marks.ts`)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, requireSession } from "../../../../lib/http/api";
import { liveSeenBy } from "../../../../lib/live/release";
import { isSketchId } from "../../../../lib/sketches/id";
import { listableGistId } from "../../../../lib/sketches/revision-view";
import { getSketch } from "../../../../lib/sketches/store";
import { listSubmissionMarks } from "../../../../lib/studios/submission-marks";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const GET: APIRoute = async ({ params, request }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();
  const stored = await getSketch(env.DB, id);
  if (stored === null) return notFound();
  const sketch = await liveSeenBy(request, stored);
  const gistId = listableGistId(sketch);

  return Response.json(
    {
      submissions:
        gistId === null
          ? []
          : await listSubmissionMarks(
              env.DB,
              sketch,
              gistId,
              auth.session.user.id
            ),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
