/**
 * 認可画面から戻ってくるエンドポイント (ADR 0009)。
 *
 * ここで受け取ったアクセストークンは**ブラウザへ渡さない**。封筒に入れて D1 に置き、
 * ブラウザにはセッション ID だけを cookie で返す。移植元 (canvastage) が
 * インライン script で `window.opener` にトークンを postMessage していた部分は、
 * まるごとこの形に置き換わる。
 *
 * 今の版の利用規約に同意していない人は、戻り先へ直接返さず同意の画面を挟む
 * (#290 / ADR 0045)。戻り先は同意の画面の `next` に載せて渡す (`afterLoginPath`)。
 */

import { env, waitUntil } from "cloudflare:workers";
import type { APIRoute } from "astro";

import { trustedOrigins } from "../../../lib/cast/cast-origin";
import {
  exchangeCodeForToken,
  fetchViewer,
  GitHubOAuthError,
} from "../../../lib/github/oauth";
import { splitLocale } from "../../../lib/i18n/locale";
import { afterLoginPath } from "../../../lib/legal/after-login";
import { readTermsVersion } from "../../../lib/legal/config";
import { pendingTermsVersion } from "../../../lib/legal/gate";
import { hasAcceptedTerms } from "../../../lib/legal/store";
import { hasPendingSync } from "../../../lib/sketches/gist-outbox";
import { wakeGistSync } from "../../../lib/sketches/gist-sync-queue";
import {
  buildClearedReturnToCookie,
  buildClearedStateCookie,
  buildSessionCookie,
  decodeReturnToCookie,
  readCookie,
  RETURN_TO_COOKIE,
  STATE_COOKIE,
} from "../../../lib/session/cookie";
import {
  AuthConfigError,
  callbackUrl,
  githubOrigins,
  readOAuthConfig,
  tokenKey,
} from "../../../lib/session/context";
import { sanitizeReturnTo } from "../../../lib/session/return-to";
import { createSession } from "../../../lib/session/store";

export const prerender = false;

/**
 * 認可の結果を伝える相手。戻り先 cookie が無い・通らないときの既定。
 *
 * **失敗はいつもここへ戻す**。失敗の理由 (`?auth=`) を画面へ出すのはエディタの
 * アカウントメニューだけなので、ほかのページへ戻すと黙って失敗したように見える。
 */
const RETURN_PATH = "/edit";

/** 認可フローで持ち回った cookie はどの結果でも捨てる。 */
const CLEARED_ROUND_TRIP_COOKIES = [
  buildClearedStateCookie(),
  buildClearedReturnToCookie(),
];

/**
 * 失敗の理由。**固定の語彙に絞る**のは、外から来た文字列をそのまま URL に載せて
 * 画面へ出す経路を作らないため。
 */
type Failure = "denied" | "invalid_state" | "failed";

function redirect(path: string, cookies: readonly string[]): Response {
  const headers = new Headers({ Location: path, "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/** 控えておいた戻り先。cookie の中身も外から来た値として扱い、送り出すときと同じ検査を通す。 */
function returnToOf(request: Request, url: URL): string {
  const stored = readCookie(request.headers.get("Cookie"), RETURN_TO_COOKIE);
  return (
    sanitizeReturnTo(decodeReturnToCookie(stored), trustedOrigins(url)) ??
    RETURN_PATH
  );
}

/** 失敗を知らせる画面へ。言語は、ログインを始めた画面に合わせる。 */
function failurePath(reason: Failure, returnTo: string, url: URL): string {
  const base = splitLocale(new URL(returnTo, url).pathname)?.base ?? "";
  return `${base}${RETURN_PATH}?auth=${reason}`;
}

/** 控えに版があれば作者の送り手を起こす。失敗はログに残すだけ (日次の Cron が起こし直す)。 */
async function resumeGistSync(userId: number): Promise<void> {
  try {
    // ログインし直した合図も渡す。断られた印を下ろし、エディタに再ログインの案内を出し続けない (#1041)。
    if (await hasPendingSync(env.DB, userId)) {
      await wakeGistSync(userId, false, true);
    }
  } catch (error) {
    console.error("Gist への同期を再開できませんでした", userId, error);
  }
}

export const GET: APIRoute = async ({ request, url }) => {
  const returnTo = returnToOf(request, url);
  const fail = (reason: Failure): Response =>
    redirect(failurePath(reason, returnTo, url), CLEARED_ROUND_TRIP_COOKIES);

  // 利用者が認可画面で拒否した場合も、ここに `error` 付きで戻ってくる。
  if (url.searchParams.get("error") !== null) return fail("denied");

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expectedState = readCookie(request.headers.get("Cookie"), STATE_COOKIE);

  // state は 1 回の認可フローで使い切る。cookie が無い = 経路を踏んでいない。
  if (code === null || state === null || expectedState === null) {
    return fail("invalid_state");
  }
  if (state !== expectedState) return fail("invalid_state");

  let config;
  try {
    config = readOAuthConfig();
  } catch (error) {
    if (error instanceof AuthConfigError) {
      return Response.json({ error: error.message }, { status: 500 });
    }
    throw error;
  }

  const origins = githubOrigins();

  try {
    const token = await exchangeCodeForToken({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      code,
      redirectUri: callbackUrl(url),
      webOrigin: origins.web,
    });
    const viewer = await fetchViewer(origins.api, token);

    const rawId = await createSession(
      env.DB,
      await tokenKey(config),
      viewer,
      token,
      Date.now()
    );

    // 戻ってきた作者の、Gist へまだ送れていない版を送り始める (#1014 / ADR 0153 決定 5)。
    // ログアウト中は送り手が止まって待っている。ログインの応答は待たせない。
    waitUntil(resumeGistSync(viewer.id));

    // 初めてのログイン (や規約の改訂後) は、同意の画面を挟んでから戻り先へ送る。
    const pending = await pendingTermsVersion(readTermsVersion(), (version) =>
      hasAcceptedTerms(env.DB, viewer.id, version)
    );

    return redirect(afterLoginPath(returnTo, pending), [
      buildSessionCookie(rawId),
      ...CLEARED_ROUND_TRIP_COOKIES,
    ]);
  } catch (error) {
    if (error instanceof GitHubOAuthError) return fail("failed");
    throw error;
  }
};
