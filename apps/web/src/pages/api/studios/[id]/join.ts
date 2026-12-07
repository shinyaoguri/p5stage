/**
 * 招待 URL からメンバーとして参加する (#207 / #282、ADR 0035 の決定 5・ADR 0043 の決定 3)。
 *
 * 本文の `token` が今の招待の鍵と合えば member として所属する。何度叩いても
 * 行は増えず、既に主催なら主催のまま (`joinByInviteToken`)。
 *
 * 鍵が合わない・スタジオが無い・受付を閉じたスタジオに新しく入ろうとした、はどれも同じ 404。
 * 区別すると、鍵を当てずっぽうで試す相手に手掛かりを与える。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId, isInviteToken } from "../../../../lib/studios/id";
import { studioPath } from "../../../../lib/studios/paths";
import { joinByInviteToken } from "../../../../lib/studios/store";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";

export const prerender = false;

function invalidInvite(): Response {
  return jsonError(
    404,
    "not_found",
    "招待 URL が無効です。主催に新しい URL を確かめてください"
  );
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isStudioId(id)) return invalidInvite();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const token =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>).token
      : undefined;
  if (typeof token !== "string" || !isInviteToken(token)) {
    return invalidInvite();
  }

  const role = await joinByInviteToken(
    env.DB,
    id,
    token,
    auth.session.user.id,
    Date.now()
  );
  if (role === null) return invalidInvite();

  return Response.json(
    { role, next: studioPath(id) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
