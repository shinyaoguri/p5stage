/**
 * コレクションの編集と削除 (#207 / #282、ADR 0035・0043)。主催だけ。
 *
 * - `PATCH` — タイトル・説明・締切・準備中・主催だけ・雛形をまとめて書き換える
 *   (`parseCollectionInput`)。雛形を変えるときは、雛形にできる作品か確かめる (400 で理由)
 * - `DELETE` — 消す。中に出された作品の記録も消える (作品そのものは消えない)
 *
 * 主催でない・そのスタジオのコレクションでない、はどれも「無い」と同じ 404。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { canUseOperation } from "../../../../../lib/release/access";
import { isStudioId } from "../../../../../lib/studios/id";
import {
  getCollectionStageId,
  stageAssignable,
} from "../../../../../lib/studios/collection-stage";
import {
  StudioInputError,
  parseCollectionInput,
} from "../../../../../lib/studios/input";
import { studioUnavailable } from "../../../../../lib/studios/release";
import { TEMPLATE_REJECTION_MESSAGES } from "../../../../../lib/studios/template";
import {
  checkTemplate,
  deleteCollection,
  getCollectionTemplateId,
  updateCollection,
} from "../../../../../lib/studios/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";

export const prerender = false;

const NO_STORE = { "Cache-Control": "private, no-store" };

function notFound(): Response {
  return jsonError(404, "not_found", "コレクションが見つかりません");
}

export const PATCH: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let input;
  try {
    input = parseCollectionInput(parsed.body, url.origin);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  // 雛形を変えるときだけ、雛形にできる作品かを確かめる (#276 / ADR 0060)。
  const rejection = await checkTemplate(
    env.DB,
    input.templateSketchId,
    await getCollectionTemplateId(env.DB, id, cid)
  );
  if (rejection !== null) {
    return jsonError(
      400,
      "invalid_template",
      TEMPLATE_REJECTION_MESSAGES[rejection]
    );
  }

  // 映すステージ (#1432)。ステージを見せていない環境では、欄を出さないので送られてこない。
  if (
    input.stageId !== undefined &&
    !(
      canUseOperation(request, auth.session, { kind: "stage.view" }) &&
      (await stageAssignable(
        env.DB,
        input.stageId,
        await getCollectionStageId(env.DB, id, cid)
      ))
    )
  ) {
    return jsonError(400, "invalid_stage", "ステージが見つかりません");
  }

  const updated = await updateCollection(
    env.DB,
    id,
    cid,
    auth.session.user.id,
    input,
    Date.now()
  );
  if (!updated) return notFound();

  return Response.json({ updated: true }, { headers: NO_STORE });
};

export const DELETE: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.close");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();

  const deleted = await deleteCollection(env.DB, id, cid, auth.session.user.id);
  if (!deleted) return notFound();

  return Response.json({ deleted: true }, { headers: NO_STORE });
};
