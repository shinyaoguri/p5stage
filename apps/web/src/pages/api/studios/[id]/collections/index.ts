/**
 * コレクションの作成と並べ替え (#207 / #282、ADR 0035・0043)。主催だけ。
 *
 * - `POST` — 末尾に足す。本文は `parseCollectionInput` の形
 * - `PUT` — `{ order: string[] }` の順に並べ直す。そのスタジオの全コレクションを送る
 *
 * 主催でなければ「無い」と同じ 404 (ADR 0035 の決定 3)。主催かどうかは
 * `store.ts` の SQL 条件で確かめる。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { canUseOperation } from "../../../../../lib/release/access";
import { isStudioId } from "../../../../../lib/studios/id";
import { stageAssignable } from "../../../../../lib/studios/collection-stage";
import {
  StudioInputError,
  parseCollectionInput,
} from "../../../../../lib/studios/input";
import { studioUnavailable } from "../../../../../lib/studios/release";
import { TEMPLATE_REJECTION_MESSAGES } from "../../../../../lib/studios/template";
import {
  checkTemplate,
  createCollection,
  reorderCollections,
} from "../../../../../lib/studios/store";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../../../lib/limits/response";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";

export const prerender = false;

/** 1 スタジオのコレクションの数として十分に大きい上限。並べ替えの本文の足切り。 */
const MAX_COLLECTIONS = 500;

const NO_STORE = { "Cache-Control": "private, no-store" };

function notFound(): Response {
  return jsonError(404, "not_found", "スタジオが見つかりません");
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  if (!isStudioId(id)) return notFound();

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

  // 雛形にできる作品かを確かめる (#276 / ADR 0060)。
  const rejection = await checkTemplate(env.DB, input.templateSketchId, null);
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
      (await stageAssignable(env.DB, input.stageId, null))
    )
  ) {
    return jsonError(400, "invalid_stage", "ステージが見つかりません");
  }

  const limited = await checkDailyLimit(
    env.DB,
    auth.session.user.id,
    "create",
    1,
    Date.now()
  );
  if (limited !== null) return limited;

  let collection;
  try {
    collection = await createCollection(
      env.DB,
      id,
      auth.session.user.id,
      input,
      Date.now()
    );
  } catch (error) {
    return creationLimitResponse(error);
  }
  if (collection === null) return notFound();

  return Response.json({ collection }, { status: 201, headers: NO_STORE });
};

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  if (!isStudioId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const order =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>).order
      : undefined;
  if (
    !Array.isArray(order) ||
    order.length > MAX_COLLECTIONS ||
    !order.every((item) => typeof item === "string" && isStudioId(item)) ||
    new Set(order).size !== order.length
  ) {
    return jsonError(
      400,
      "invalid_input",
      "並び順はコレクションの ID の重ならない配列で指定してください"
    );
  }

  const reordered = await reorderCollections(
    env.DB,
    id,
    auth.session.user.id,
    order as string[],
    Date.now()
  );
  if (!reordered) return notFound();

  return Response.json({ reordered: true }, { headers: NO_STORE });
};
