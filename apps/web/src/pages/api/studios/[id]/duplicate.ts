/**
 * 次の回のためにスタジオを複製する (#272)。主催だけ。
 *
 * 本文は新しいスタジオのタイトルと説明 (`parseStudioInput` — 作るときと同じ検証)。
 * 写すのは設定 (見える範囲・参加の仕方・既定のライセンス) とコレクションの形で、
 * 締切は元のスタジオを作ってからの経過を週単位に丸めてずらす (`lib/studios/duplicate.ts`)。
 * 作品・メンバー・招待の鍵は持ち越さない。複製した人が新しいスタジオの作成者になる。
 *
 * 主催でなければ「無い」と同じ 404 を返す (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId } from "../../../../lib/studios/id";
import {
  StudioInputError,
  parseStudioInput,
} from "../../../../lib/studios/input";
import { studioPath } from "../../../../lib/studios/paths";
import { studioUnavailable } from "../../../../lib/studios/release";
import { duplicateStudio } from "../../../../lib/studios/store";
import {
  checkDailyLimit,
  creationLimitResponse,
} from "../../../../lib/limits/response";
import {
  jsonError,
  readJsonBody,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "スタジオが見つかりません");
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.create");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id)) return notFound();

  const parsed = await readJsonBody(request);
  if ("response" in parsed) return parsed.response;

  let input;
  try {
    input = parseStudioInput(parsed.body);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const limited = await checkDailyLimit(
    env.DB,
    auth.session.user.id,
    "create",
    1,
    Date.now()
  );
  if (limited !== null) return limited;

  let created;
  try {
    created = await duplicateStudio(
      env.DB,
      id,
      auth.session.user.id,
      input,
      Date.now()
    );
  } catch (error) {
    return creationLimitResponse(error);
  }
  if (created === null) return notFound();

  return Response.json(
    {
      studio: created.studio,
      inviteToken: created.inviteToken,
      next: studioPath(created.studio.id),
    },
    // 招待の鍵は主催にだけ返す値。共有キャッシュに載せない。
    { status: 201, headers: { "Cache-Control": "private, no-store" } }
  );
};
