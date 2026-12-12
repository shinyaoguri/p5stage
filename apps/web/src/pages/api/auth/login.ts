/**
 * 認可画面へ送り出す (ADR 0009)。
 *
 * popup は使わない。トップレベルのリダイレクトなら cookie が確実に載り、
 * ポップアップブロックの考慮も要らない。編集中の内容は Phase 1-6 のドラフト
 * (IndexedDB) が持っているので、離脱して戻っても失われない。
 *
 * クエリ `next` で戻り先 (同一オリジンのパス) を受け取り、state と並べて cookie に置く。
 * 認可 URL には載せない — 戻り先を GitHub とのリダイレクトに乗せず、こちらの cookie
 * だけで持ち回る。
 * 検査を通らない値は黙って捨て、callback の既定の戻り先に任せる。
 */

import type { APIRoute } from "astro";

import { trustedOrigins } from "../../../lib/cast/cast-origin";
import { buildAuthorizeUrl } from "../../../lib/github/oauth";
import {
  buildClearedReturnToCookie,
  buildReturnToCookie,
  buildStateCookie,
} from "../../../lib/session/cookie";
import {
  AuthConfigError,
  callbackUrl,
  githubOrigins,
  readOAuthConfig,
} from "../../../lib/session/context";
import { NEXT_PARAM, sanitizeReturnTo } from "../../../lib/session/return-to";

export const prerender = false;

export const GET: APIRoute = ({ url }) => {
  let config;
  try {
    config = readOAuthConfig();
  } catch (error) {
    if (error instanceof AuthConfigError) {
      return Response.json({ error: error.message }, { status: 500 });
    }
    throw error;
  }

  // CSRF 対策。同じ値を cookie にも置き、戻ってきたときに突き合わせる。
  // cookie は `__Host-` なので、実行オリジン (same-site) からは書き換えられない。
  const state = crypto.randomUUID();

  const authorizeUrl = buildAuthorizeUrl({
    clientId: config.clientId,
    redirectUri: callbackUrl(url),
    state,
    webOrigin: githubOrigins().web,
  });

  // 戻り先が無い・通らないときは、前の認可フローの残りを確実に消す (別のフローの
  // 戻り先を取り違えない)。
  // 戻り先は本体のパスか、cast の顔の URL (#673 / ADR 0081 決定 2)。
  const next = sanitizeReturnTo(
    url.searchParams.get(NEXT_PARAM),
    trustedOrigins(url)
  );

  const headers = new Headers({
    Location: authorizeUrl,
    // 認可画面への入口を中間キャッシュに残さない。
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", buildStateCookie(state));
  headers.append(
    "Set-Cookie",
    next === null ? buildClearedReturnToCookie() : buildReturnToCookie(next)
  );

  return new Response(null, { status: 302, headers });
};
