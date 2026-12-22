/**
 * 作品へのいいね (#201 / ADR 0033 の決定 1・2)。
 *
 * - `GET`    — ログインしている人から見た状態 `{ liked, count }`
 * - `PUT`    — 付ける (冪等)
 * - `DELETE` — 外す (冪等)
 *
 * 作品ページの HTML は共有キャッシュに載るので、件数だけを載せ、「自分が押したか」は
 * ここから引く。応答はどれも人ごとに違うので `private, no-store`。
 *
 * 付ける・外すは利用者ごとに頻度を抑える (rate limiting binding — 超えたら 429)。
 * 作品を引く前に数えるので、無い作品への連打も D1 に届かない
 * (`lib/sketches/like-rate-limit.ts`)。状態を引く `GET` は数えない。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import {
  jsonError,
  rejectForeignOrigin,
  requireSession,
} from "../../../../lib/http/api";
import { liveSeenBy } from "../../../../lib/live/release";
import { isSketchId } from "../../../../lib/sketches/id";
import { checkLikeRateLimit } from "../../../../lib/sketches/like-rate-limit";
import {
  planReaction,
  type ReactionAction,
} from "../../../../lib/sketches/reaction";
import {
  getLikeState,
  type LikeState,
  setLike,
} from "../../../../lib/sketches/reactions-store";
import { getSketch } from "../../../../lib/sketches/store";

export const prerender = false;

function noStore(body: LikeState): Response {
  return Response.json(body, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

function notFound(): Response {
  return jsonError(404, "not_found", "作品が見つかりません");
}

export const GET: APIRoute = async ({ params, request }) => {
  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();
  // tombstone は「無い」扱い (getSketch が引かない)。
  if ((await getSketch(env.DB, id)) === null) return notFound();

  return noStore(await getLikeState(env.DB, id, auth.session.user.id));
};

async function change(
  params: Record<string, string | undefined>,
  request: Request,
  url: URL,
  action: ReactionAction
): Promise<Response> {
  const foreign = rejectForeignOrigin(request, url);
  if (foreign !== null) return foreign;

  const auth = await requireSession(request, Date.now());
  if ("response" in auth) return auth.response;

  const limited = await checkLikeRateLimit(
    env.LIKE_RATE_LIMITER,
    auth.session.user.id
  );
  if (limited !== null) return limited;

  const id = params.id ?? "";
  if (!isSketchId(id)) return notFound();

  // 顔の無い作品に付けられるのはライブ中だけ。見せない相手にはライブでない作品として扱う (#1182)。
  const sketch = await getSketch(env.DB, id);
  const plan = planReaction(
    sketch && (await liveSeenBy(request, sketch)),
    auth.session.user.id,
    action
  );
  if (plan.kind === "reject") {
    return jsonError(plan.status, plan.code, plan.message);
  }

  return noStore(
    await setLike(
      env.DB,
      id,
      auth.session.user.id,
      action === "add",
      Date.now()
    )
  );
}

export const PUT: APIRoute = ({ params, request, url }) =>
  change(params, request, url, "add");

export const DELETE: APIRoute = ({ params, request, url }) =>
  change(params, request, url, "remove");
