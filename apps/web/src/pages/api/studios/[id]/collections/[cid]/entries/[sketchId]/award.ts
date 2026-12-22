/**
 * 出された作品に受賞などの印を付ける・外す (#533 / ADR 0093)。主催だけ。
 *
 * 本文は `{ award, rank }`。`award` が null か空なら印を外す。印は結果を発表するまで主催にしか
 * 見えない (`awardsShown`)。付けられるのはメンバーが出した行だけで、ピックには付けない
 * (`canAward` と同じ規則を `setEntryAward` が SQL の条件で守る)。
 *
 * 主催でない・行が無い・ピック、はどれも同じ 404 (ADR 0035 の決定 3)。形が違えば 400。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../../../lib/http/api";
import { isSketchId } from "../../../../../../../../lib/sketches/id";
import { isStudioId } from "../../../../../../../../lib/studios/id";
import {
  StudioInputError,
  parseAward,
} from "../../../../../../../../lib/studios/input";
import { studioUnavailable } from "../../../../../../../../lib/studios/release";
import { setEntryAward } from "../../../../../../../../lib/studios/store";
import type { EntryAward } from "../../../../../../../../lib/studios/studio";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "出された作品が見つかりません");
}

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  const sketchId = params.sketchId ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id) || !isStudioId(cid) || !isSketchId(sketchId)) {
    return notFound();
  }

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let award: EntryAward | null;
  try {
    award = parseAward(parsed.body);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const updated = await setEntryAward(
    env.DB,
    id,
    cid,
    sketchId,
    auth.session.user.id,
    award
  );
  if (!updated) return notFound();

  return Response.json(
    { award },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
