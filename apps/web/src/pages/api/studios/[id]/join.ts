/**
 * スタジオにメンバーとして参加する (#207 / #282 / #283、ADR 0035 の決定 5・ADR 0043 の決定 3・7)。
 *
 * - 本文に `token` があれば招待 URL からの参加。今の招待の鍵と合えば member として所属する
 *   (`joinByInviteToken`)
 * - `token` が無ければページの「参加する」からの参加。スタジオが unlisted かつ open で
 *   受付中のときだけ所属する (`joinOpenStudio`)
 *
 * どちらも何度叩いても行は増えず、既に主催なら主催のまま。
 *
 * 本文に `name` があれば、参加したスタジオの中だけで使う名前として名乗る (#538 /
 * ADR 0082)。名乗ることは必須にしない。値が使えなければ参加する前に 400 で断る。
 *
 * 鍵が合わない・スタジオが無い・受付を閉じたスタジオに新しく入ろうとした・open でない、
 * はどれも同じ 404。区別すると、鍵を当てずっぽうで試す相手や members のスタジオの
 * 存在を確かめたい相手に手掛かりを与える。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId, isInviteToken } from "../../../../lib/studios/id";
import {
  parseMemberName,
  StudioInputError,
} from "../../../../lib/studios/input";
import { studioPath } from "../../../../lib/studios/paths";
import { studioUnavailable } from "../../../../lib/studios/release";
import {
  joinByInviteToken,
  joinOpenStudio,
  setMemberName,
} from "../../../../lib/studios/store";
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
  const closed = studioUnavailable(request, auth.session, "studio.participate");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  if (!isStudioId(id)) return invalidInvite();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;
  const record =
    typeof parsed.body === "object" && parsed.body !== null
      ? (parsed.body as Record<string, unknown>)
      : {};
  const token = record.token;

  // 名前は参加する前に読み切る。参加してから断ると、名乗れないまま所属だけが残る。
  let name: string | null;
  try {
    name = parseMemberName(record.name);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  let role;
  if (token === undefined) {
    role = await joinOpenStudio(env.DB, id, auth.session.user.id, Date.now());
    if (role === null) {
      return jsonError(404, "not_found", "このスタジオには参加できません");
    }
  } else {
    if (typeof token !== "string" || !isInviteToken(token)) {
      return invalidInvite();
    }
    role = await joinByInviteToken(
      env.DB,
      id,
      token,
      auth.session.user.id,
      Date.now()
    );
    if (role === null) return invalidInvite();
  }

  if (name !== null) {
    await setMemberName(env.DB, id, auth.session.user.id, name);
  }

  return Response.json(
    { role, next: studioPath(id) },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
