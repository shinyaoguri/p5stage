/**
 * 主催だけのコレクションを「メンバーに見せる」(#273 / ADR 0055 の決定 2)。主催だけ。
 *
 * 試験や審査の後の発表で、出された作品を一斉にメンバーへ見せる。締切では自動で開かない。
 * 出された作品の行には触らず、コレクションの `hosts_only` を外すだけ (編集で隠し直せる)。
 *
 * 主催でない・コレクションが無い・既に見せてある、はどれも同じ 404 (ADR 0035 の決定 3)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../../../lib/http/api";
import { isStudioId } from "../../../../../../lib/studios/id";
import { studioUnavailable } from "../../../../../../lib/studios/release";
import { revealCollection } from "../../../../../../lib/studios/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "コレクションが見つかりません");
}

export const POST: APIRoute = async ({ request, url, params }) => {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  const cid = params.cid ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id) || !isStudioId(cid)) return notFound();

  const revealed = await revealCollection(
    env.DB,
    id,
    cid,
    auth.session.user.id,
    Date.now()
  );
  if (!revealed) return notFound();

  return Response.json(
    { revealed: true },
    { headers: { "Cache-Control": "private, no-store" } }
  );
};
