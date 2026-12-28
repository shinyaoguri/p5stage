/** 本人へのお知らせ (#1558 / ADR 0444)。`at` は、見たことにするとき (`PUT seen`) に送り返す時刻。 */

import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { assetsOrigin } from "../../../lib/assets/delivery-origin";
import { noticeUser, privateJson } from "../../../lib/notices/api";
import { listNotices } from "../../../lib/notices/store";
import { canUseOperation } from "../../../lib/release/access";

export const prerender = false;

export const GET: APIRoute = async ({ request, url }) => {
  const auth = await noticeUser(request, url);
  if ("response" in auth) return auth.response;
  const { session } = auth;
  const at = Date.now();
  const notices = await listNotices(
    env.DB,
    session.user.id,
    at,
    {
      live: canUseOperation(request, session, { kind: "live.view" }),
      studios: canUseOperation(request, session, { kind: "studio.view" }),
    },
    assetsOrigin()
  );
  return privateJson({ at, notices });
};
