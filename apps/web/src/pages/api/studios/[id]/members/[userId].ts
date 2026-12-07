/**
 * 主催の立場を変える (#271)。本文の `role` が `host` なら主催にする、`member` なら
 * 主催から外す (本人なら降りる)。
 *
 * - 主催にするのは作成者だけ。対象はメンバー (主催用の招待 URL は無い)
 * - 外すのは作成者か本人。作成者は外されない
 * - 外しても降りても所属は残り、メンバーに戻る
 *
 * 規則は `canChangeHost` (`lib/studios/access.ts`) が正本で、書き込みの条件
 * (`changeHostRole`) にも同じ規則がある。変えられなければ、理由を問わず同じ 404 を
 * 返す — 区別すると、非所属者がスタジオや所属の有無を確かめられてしまう
 * (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId } from "../../../../../lib/studios/id";
import {
  StudioInputError,
  parseHostChange,
  parseMemberUserId,
} from "../../../../../lib/studios/input";
import { changeHostRole } from "../../../../../lib/studios/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../lib/http/api";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "スタジオかメンバーが見つかりません");
}

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  const userId = parseMemberUserId(params.userId);
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id) || userId === null) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let change;
  try {
    change = parseHostChange(parsed.body);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const changed = await changeHostRole(
    env.DB,
    id,
    auth.session.user.id,
    userId,
    change
  );
  if (!changed) return notFound();

  return Response.json(
    { role: change === "promote" ? "host" : "member" },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
