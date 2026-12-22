/**
 * スタジオの中だけで使う名前を名乗る・変える・消す (#538 / ADR 0082)。
 *
 * `PUT` の本文は `{ name }`。空 (や null) なら未設定に戻す。名乗れるのは本人だけなので、
 * 書くのは自分の所属の行だけ (`setMemberName`)。所属していなければ (外された・削除した
 * スタジオ・無い ID も) 404 — 「見つからない」と「権限が無い」を区別しない (ADR 0035 の決定 3)。
 *
 * 名前はプレーンテキストで、前後の空白を落として NFC に正規化し、制御文字を断り、40 文字まで
 * (`parseMemberName`)。応答は共有キャッシュに載せない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { isStudioId } from "../../../../lib/studios/id";
import {
  parseMemberName,
  StudioInputError,
} from "../../../../lib/studios/input";
import { studioUnavailable } from "../../../../lib/studios/release";
import { setMemberName } from "../../../../lib/studios/store";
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

export const PUT: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.participate");
  if (closed !== null) return closed;

  const id = params.id ?? "";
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

  let name: string | null;
  try {
    name = parseMemberName((body as Record<string, unknown>).name);
  } catch (error) {
    if (error instanceof StudioInputError) {
      return jsonError(400, "invalid_input", error.message);
    }
    throw error;
  }

  const updated = await setMemberName(env.DB, id, auth.session.user.id, name);
  if (!updated) return notFound();

  return Response.json(
    { name },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
