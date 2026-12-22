/**
 * Dev の入口 (#1189 / ADR 1136)。指定した開発者の要求だけを Astro へ渡す。
 *
 * 機能ごとの判定 (`access.ts`) に任せず、Worker の入口でまとめて断る。Dev には開発中の機能が
 * 載るので、判定の付け忘れが 1 つあっても外へ見えない形にする。Beta と本番はここを通らない。
 *
 * **素材と Cast のホストでは本人を見ない。** セッションの Cookie は `__Host-` で本体のホストに
 * 限られ、どちらにも届かない。素材は本番と同じく推測できない URL を知る人へ配り、Cast は中身の無い
 * 画面だけを配る。Cast が読むデータは本体の API なので、ここで判定する。
 */
import { closedRobotsTxt, robotsResponse } from "@p5stage/shared";

import { createCspNonce } from "../csp/policy";
import { webEnvironment } from "../http/environment";
import { currentSession } from "../session/context";
import { LOGIN_PATH, NEXT_PARAM } from "../session/return-to";
import { isDeveloper } from "./developers";

type Values = Record<string, unknown>;

const CLOSED = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
};

/** 公開済みのソースから作った、誰に見せてもよいファイル。符号化した区切り文字は通さない。 */
const STATIC_FILE = /^\/(_astro\/[\w.@-]+|favicon[\w-]*\.svg)$/;

const OPEN_READS = new Set([
  LOGIN_PATH,
  "/api/auth/callback",
  // 誰としてログインしているかだけを、本人に返す。Cast の画面も引く。
  "/api/auth/session",
  // ビルドに埋め込んだ版。配信の後に、出た版を確かめるのに使う。
  "/api/revision",
]);

/**
 * 指定を外れた本人に残す閲覧と退避 (ADR 1145 決定 1)。所有者の確認は渡した先の
 * `own.view` / `own.export` が行い、他人のものには「無い」と答える。
 */
const OWN_EXPORTS = [
  /^\/api\/sketches\/[\w-]+\/archive(\/[\w-]+)?$/,
  /^\/api\/stages\/[\w-]+(\/[\w-]+)?$/,
  /^\/stages\/(?!new$)[\w-]+$/,
];

const isRead = (request: Request) =>
  request.method === "GET" || request.method === "HEAD";

function isOpen(request: Request, url: URL, values: Values): boolean {
  if (isRead(request))
    return OPEN_READS.has(url.pathname) || STATIC_FILE.test(url.pathname);
  if (request.method === "POST") return url.pathname === "/api/auth/logout";
  // preflight には Cookie が載らない。答えるのは CORS の可否だけ (middleware)。
  return (
    request.method === "OPTIONS" &&
    url.pathname.startsWith("/api/") &&
    request.headers.get("Origin") === values.PUBLIC_CAST_ORIGIN
  );
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function closedPage(url: URL, signedIn: boolean): Response {
  const nonce = createCspNonce();
  const login = `${LOGIN_PATH}?${NEXT_PARAM}=${encodeURIComponent(url.pathname + url.search)}`;
  const failed = url.searchParams.has("auth")
    ? "<p>ログインできませんでした。もう一度お試しください。</p>"
    : "";
  const action = signedIn
    ? `<p>ログイン中のアカウントは、開発者に指定されていません。</p>
<p><button type="button" id="logout">ログアウト</button></p>
<script nonce="${nonce}">
document.getElementById("logout").addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  location.reload();
});
</script>`
    : `${failed}<p><a href="${escapeHtml(login)}">GitHub でログイン</a></p>`;
  return new Response(
    `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>開発者専用 — p5stage Dev</title>
<style nonce="${nonce}">body{max-width:36rem;margin:4rem auto;padding:0 1rem;font-family:system-ui,sans-serif;line-height:1.7}</style>
</head>
<body>
<main>
<h1>p5stage Dev は開発者専用です</h1>
<p>開発中の版を確かめるための環境です。作品を見る・作るには <a href="https://p5stage.org/">p5stage.org</a> をお使いください。</p>
${action}
</main>
</body>
</html>
`,
    {
      status: 403,
      headers: {
        ...CLOSED,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      },
    }
  );
}

function refuse(request: Request, url: URL, signedIn: boolean): Response {
  if (
    isRead(request) &&
    !url.pathname.startsWith("/api/") &&
    request.headers.get("Upgrade") === null
  )
    return closedPage(url, signedIn);
  return Response.json(
    {
      error: "developers_only",
      message: "Dev は指定した開発者だけが使えます",
    },
    { status: 403, headers: CLOSED }
  );
}

/** Dev の本体へ来た要求か。ホストと設定の照合は `blockUnreleasedRequest` が先に済ませている。 */
const isDevWeb = (url: URL, values: Values) =>
  webEnvironment(values) === "dev" && url.origin === values.PUBLIC_WEB_ORIGIN;

/** 通してよければ null。断るときはその応答。 */
export async function devGate(
  request: Request,
  values: Values
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isDevWeb(url, values)) return null;
  if (isRead(request) && url.pathname === "/robots.txt")
    return robotsResponse(closedRobotsTxt());
  if (isOpen(request, url, values)) return null;

  const session = await currentSession(request, Date.now());
  if (session !== null) {
    if (isDeveloper(values.DEVELOPER_GITHUB_IDS, session.user.id)) return null;
    if (
      isRead(request) &&
      OWN_EXPORTS.some((pattern) => pattern.test(url.pathname))
    )
      return null;
  }
  return refuse(request, url, session !== null);
}

/** Dev の本体の応答を、共有キャッシュと検索に載せない。 */
export function markDevResponse(
  request: Request,
  response: Response,
  values: Values
): Response {
  const url = new URL(request.url);
  if (
    // WebSocket の応答は作り直すと接続が切れる。
    response.status === 101 ||
    !isDevWeb(url, values) ||
    STATIC_FILE.test(url.pathname)
  )
    return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CLOSED)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
