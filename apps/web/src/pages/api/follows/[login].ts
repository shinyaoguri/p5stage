/**
 * フォローする・やめる・しているか (#1558 / ADR 0444)。どれも冪等で、`{ following }` を返す。
 *
 * 本人から見た状態だけを返し、相手の側のフォロワーには触れない。書く操作の頻度は、いいねと同じ
 * binding を別の鍵で数える (60 秒に 20 回)。
 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { jsonError } from "../../../lib/http/api";
import { noticeUser, privateJson } from "../../../lib/notices/api";
import { isGitHubLogin } from "../../../lib/sketches/content";
import {
  FOLLOW_LIMIT,
  follow,
  isFollowing,
  unfollow,
} from "../../../lib/users/follows";
import { getUserByLogin } from "../../../lib/users/store";

export const prerender = false;

async function tooMany(userId: number): Promise<Response | null> {
  try {
    const { success } = await env.LIKE_RATE_LIMITER.limit({
      key: `follow:${userId}`,
    });
    if (success) return null;
  } catch (error) {
    // 数えられないだけで止めない (正しさは D1 の一意制約が守る)。
    console.error("follow-rate-limit", error);
    return null;
  }
  return jsonError(
    429,
    "rate_limited",
    "フォローの操作が続いたため、少し受け付けを止めています。1 分ほど待ってからお試しください"
  );
}

const handle: APIRoute = async ({ params, request, url }) => {
  const auth = await noticeUser(request, url);
  if ("response" in auth) return auth.response;
  const me = auth.session.user.id;
  if (request.method !== "GET") {
    const limited = await tooMany(me);
    if (limited !== null) return limited;
  }

  const login = params.login ?? "";
  const user = isGitHubLogin(login)
    ? await getUserByLogin(env.DB, login)
    : null;
  if (user === null) {
    return jsonError(404, "user_not_found", "この人は見つかりません");
  }
  if (request.method === "PUT") {
    if (user.id === me) {
      return jsonError(400, "own_follow", "自分はフォローできません");
    }
    if (!(await follow(env.DB, me, user.id, Date.now()))) {
      return jsonError(
        409,
        "follow_limit",
        `フォローできるのは ${FOLLOW_LIMIT} 人までです`
      );
    }
  } else if (request.method === "DELETE") {
    await unfollow(env.DB, me, user.id);
  }
  return privateJson({
    following: await isFollowing(env.DB, me, user.id),
  });
};

export const GET: APIRoute = handle;
export const PUT: APIRoute = handle;
export const DELETE: APIRoute = handle;
