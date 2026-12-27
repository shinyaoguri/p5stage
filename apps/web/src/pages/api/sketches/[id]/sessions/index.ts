/**
 * 書く過程の早送りの並び (#1511 / ADR 0156)。
 *
 * `GET` → `{ sessions: [{ at, frames: [{ at, revision }] }] }` (古い順)。画像は
 * `stills/[name].ts`。作者本人には、引っ込めた回と静止画の無い回も `seq`・`hidden` を添えて返す。
 *
 * 作品ページが、再生を押したとき (作者には開いたとき) に 1 回引く。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError } from "../../../../../lib/http/api";
import { refuseUnsupported } from "../../../../../lib/release/required-feature";
import { viewerIdOf } from "../../../../../lib/session/context";
import { isSketchId } from "../../../../../lib/sketches/id";
import { listableGistId } from "../../../../../lib/sketches/revision-view";
import { getSketch } from "../../../../../lib/sketches/store";
import {
  readTimelapse,
  type TimelapseSession,
} from "../../../../../lib/sketches/timelapse";

export const prerender = false;

function sessions(list: readonly TimelapseSession[]): Response {
  return Response.json(
    { sessions: list },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export const GET: APIRoute = async ({ params, request }) => {
  const id = params.id ?? "";
  const sketch = isSketchId(id) ? await getSketch(env.DB, id) : null;
  if (sketch === null) {
    return jsonError(404, "not_found", "作品が見つかりません");
  }
  const unsupported = refuseUnsupported(sketch.requiredFeature, "sketch");
  if (unsupported !== null) return unsupported;

  // 凍結した作品は過程を見せない (ADR 0109 決定 5 — 履歴と同じ)。
  if (listableGistId(sketch) === null) return sessions([]);
  const own = (await viewerIdOf(request)) === sketch.ownerId;
  return sessions(await readTimelapse(env.DB, sketch, own));
};
