/**
 * クラスの編集と、招待 URL の作り直し (#207 / ADR 0035)。教員だけ。
 *
 * 本文に `regenerateInvite: true` があれば招待の鍵を作り直す (古い URL はその場で
 * 効かなくなる)。タイトルなどの項目があれば書き換える。両方を 1 度に送ってもよい。
 *
 * 教員でなければ「無い」と同じ 404 を返す。区別すると、非所属者がクラスの存在を
 * ID から確かめられてしまう (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isClassId } from "../../../lib/classes/id";
import { ClassInputError, parseClassInput } from "../../../lib/classes/input";
import { regenerateInviteToken, updateClass } from "../../../lib/classes/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";

export const prerender = false;

/** クラスの列にあたる項目。どれかがあれば編集とみなし、3 つをまとめて読む。 */
const CLASS_FIELDS = ["title", "term", "description"] as const;

function notFound(): Response {
  return jsonError(404, "not_found", "クラスが見つかりません");
}

export const PATCH: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isClassId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const body = parsed.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonError(
      400,
      "invalid_input",
      "本文はオブジェクトで指定してください"
    );
  }
  const record = body as Record<string, unknown>;

  const regenerate = record.regenerateInvite === true;
  const edits = CLASS_FIELDS.some((field) => field in record);
  if (!regenerate && !edits) {
    return jsonError(400, "invalid_input", "変更する項目がありません");
  }

  let input = null;
  if (edits) {
    try {
      input = parseClassInput(record);
    } catch (error) {
      if (error instanceof ClassInputError) {
        return jsonError(400, "invalid_input", error.message);
      }
      throw error;
    }
  }

  // 教員かどうかはどちらも SQL の条件で確かめる (`store.ts`)。
  const now = Date.now();
  if (input !== null) {
    const updated = await updateClass(
      env.DB,
      id,
      auth.session.user.id,
      input,
      now
    );
    if (!updated) return notFound();
  }

  let inviteToken: string | null = null;
  if (regenerate) {
    inviteToken = await regenerateInviteToken(
      env.DB,
      id,
      auth.session.user.id,
      now
    );
    if (inviteToken === null) return notFound();
  }

  return Response.json(
    inviteToken === null ? { updated: true } : { updated: true, inviteToken },
    // 鍵は教員にだけ返す値。共有キャッシュに載せない。
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
