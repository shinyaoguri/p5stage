/**
 * スタジオの編集と、招待 URL の作り直し (#207 / #282、ADR 0035・0043)。主催だけ。
 *
 * 本文に `regenerateInvite: true` があれば招待の鍵を作り直す (古い URL はその場で
 * 効かなくなる)。タイトルなどの項目があれば書き換える。両方を 1 度に送ってもよい。
 *
 * 主催でなければ「無い」と同じ 404 を返す。区別すると、非所属者がスタジオの存在を
 * ID から確かめられてしまう (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId } from "../../../lib/studios/id";
import { StudioInputError, parseStudioInput } from "../../../lib/studios/input";
import {
  regenerateInviteToken,
  updateStudio,
} from "../../../lib/studios/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../lib/http/api";

export const prerender = false;

/** スタジオの列にあたる項目。どれかがあれば編集とみなし、2 つをまとめて読む。 */
const STUDIO_FIELDS = ["title", "description"] as const;

function notFound(): Response {
  return jsonError(404, "not_found", "スタジオが見つかりません");
}

export const PATCH: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id)) return notFound();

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
  const edits = STUDIO_FIELDS.some((field) => field in record);
  if (!regenerate && !edits) {
    return jsonError(400, "invalid_input", "変更する項目がありません");
  }

  let input = null;
  if (edits) {
    try {
      input = parseStudioInput(record);
    } catch (error) {
      if (error instanceof StudioInputError) {
        return jsonError(400, "invalid_input", error.message);
      }
      throw error;
    }
  }

  // 主催かどうかはどちらも SQL の条件で確かめる (`store.ts`)。
  const now = Date.now();
  if (input !== null) {
    const updated = await updateStudio(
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
    // 鍵は主催にだけ返す値。共有キャッシュに載せない。
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
