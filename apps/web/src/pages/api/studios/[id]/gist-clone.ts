/**
 * メンバーの作品の Gist をまとめてクローンするシェルスクリプト (#446 / ADR 0087)。
 *
 * **主催 (共同主催を含む) に Gist の場所を渡す唯一の経路** で、閲覧者に Gist の場所を
 * 渡さない決まり (ADR 0065) の例外。スタジオの設定で許している間だけ返す。
 *
 * - 未ログイン → 401
 * - 主催でない (メンバー・非所属者・無い ID・削除したスタジオ) → 404。区別すると、
 *   非所属者がスタジオの存在を ID から確かめられてしまう (ADR 0035 の決定 3)
 * - 主催だが設定がオフ → 409。Gist の ID は読みもしない
 *
 * 応答はスクリプトのファイル (`text/x-shellscript`・添付)。共有キャッシュに載せず、
 * `nosniff` で申告どおりに扱わせる (スクリプトとして読み込まれて実行されないように)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError, requireSession } from "../../../../lib/http/api";
import {
  buildGistCloneScript,
  gistCloneFileName,
} from "../../../../lib/studios/gist-clone";
import { isStudioId } from "../../../../lib/studios/id";
import { studioUnavailable } from "../../../../lib/studios/release";
import { gistScope } from "../../../../lib/sketches/gist-binding";
import { listGistCloneTargets } from "../../../../lib/studios/store";

export const prerender = false;

function notFound(): Response {
  return jsonError(404, "not_found", "スタジオが見つかりません");
}

export const GET: APIRoute = async ({ request, url, params }) => {
  const now = Date.now();
  const auth = await requireSession(request, now);
  if ("response" in auth) return auth.response;
  const closed = studioUnavailable(request, auth.session, "studio.host");
  if (closed !== null) return closed;

  const id = params.id ?? "";
  // 形が違う値を D1 まで持って行かない。存在の確認ではなく足切り。
  if (!isStudioId(id)) return notFound();

  const listing = await listGistCloneTargets(
    env.DB,
    id,
    auth.session.user.id,
    gistScope()
  );
  switch (listing.kind) {
    case "not_found":
      return notFound();
    case "disabled":
      return jsonError(
        409,
        "gist_clone_disabled",
        "このスタジオでは Gist のまとめての取得を許していません。スタジオの設定でオンにしてください"
      );
    case "ok":
      break;
  }

  const script = buildGistCloneScript({
    studioId: id,
    studioTitle: listing.studioTitle,
    collections: listing.collections,
    targets: listing.targets,
    origin: url.origin,
    now,
    locale: url.searchParams.get("locale") === "en" ? "en" : "ja",
  });

  return new Response(script, {
    headers: {
      "Content-Type": "text/x-shellscript; charset=utf-8",
      "Content-Disposition": `attachment; filename="${gistCloneFileName(id)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
