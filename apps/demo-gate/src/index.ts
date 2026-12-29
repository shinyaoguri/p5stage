/**
 * PR のデモの入口 (#1607 / ADR 1607)。`pr<番号>-demo.p5stage.org` と、その実行環境・Cast・素材のホストを受け、
 * PR の場所の Worker へ渡す。
 *
 * リポジトリは公開で、URL は誰でも読める。持ち主の通行証が無い要求は、場所の Worker を起こさずに
 * ここで断る。通行証は GitHub のログインで渡す (login.ts)。通行証の Cookie は `p5stage.org` の下のどのホストにも届くので、実行環境や Cast も
 * 同じに扱う。例外は Cookie を付けずに読まれる素材と preflight だけで、IP ごとに数を絞る。
 */
import {
  DEMO_HEADER,
  closedRobotsTxt,
  demoSlot,
  robotsResponse,
} from "@p5stage/shared";

import { finishLogin, startLogin } from "./login";
import { page } from "./page";
import {
  CALLBACK_PATH,
  LOGIN_HOST,
  LOGIN_PATH,
  PASS_COOKIE,
  readPass,
} from "./pass";

const HOST =
  /^((?:preview|cast|assets|[sc]-[a-z2-7]{26})-)?pr([1-9]\d{0,6})-demo\.p5stage\.org$/;
/** 作品が `fetch` で読む素材。中身のハッシュが名前なので、知らない人には当てられない。 */
const ASSET_PATH = /^\/a\/[0-9a-f]{64}\/[^/]+$/;

async function limited(request: Request, limiter: RateLimit): Promise<boolean> {
  const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
  return !(await limiter.limit({ key })).success;
}

/** 通行証が無くても場所の Worker へ渡す要求か。 */
function isOpen(request: Request, url: URL, role: string | undefined): boolean {
  // preflight には Cookie が載らない。答えるのは CORS の可否だけ。
  if (request.method === "OPTIONS") return true;
  return (
    role === "assets-" &&
    (request.method === "GET" || request.method === "HEAD") &&
    ASSET_PATH.test(url.pathname)
  );
}

/** 通行証は PR のコードに渡さない。 */
function withoutPass(request: Request): Request {
  const cookies = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie && !cookie.startsWith(PASS_COOKIE));
  const headers = new Headers(request.headers);
  if (cookies.length > 0) headers.set("Cookie", cookies.join("; "));
  else headers.delete("Cookie");
  // ログインの 302 を、ここで追わずにブラウザへ返す。
  return new Request(request, { headers, redirect: "manual" });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== "https:") return new Response(null, { status: 404 });
    if (url.pathname === "/robots.txt")
      return robotsResponse(closedRobotsTxt());
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET)
      return new Response(null, { status: 503 });

    if (url.hostname === LOGIN_HOST) {
      if (url.pathname !== CALLBACK_PATH || request.method !== "GET")
        return new Response(null, { status: 404 });
      return (await limited(request, env.LOGIN_RATE_LIMITER))
        ? page(
            "少し待ってください",
            "<p>1 分後にもう一度お試しください。</p>",
            429
          )
        : finishLogin(request, url, env);
    }

    const match = HOST.exec(url.hostname);
    if (match === null) return new Response(null, { status: 404 });
    const [, role, pr = ""] = match;
    const isPage = role === undefined && request.method === "GET";
    const isLogin = isPage && url.pathname === LOGIN_PATH;

    if (await readPass(request, env.GITHUB_CLIENT_SECRET, Date.now())) {
      if (isLogin) return Response.redirect(`${url.origin}/`, 303);
    } else if (isOpen(request, url, role)) {
      if (await limited(request, env.OPEN_RATE_LIMITER))
        return new Response(null, { status: 429 });
    } else if (
      isLogin ||
      // 通行証の期限が切れた人が、デモのページを開き直したとき。
      (isPage && request.headers.get("Sec-Fetch-Mode") === "navigate")
    ) {
      return startLogin(pr, env.GITHUB_CLIENT_ID);
    } else {
      return new Response(null, { status: 403 });
    }

    const slots = env as unknown as Record<string, Fetcher>;
    const response = await slots[`SLOT_${demoSlot(Number(pr))}`]!.fetch(
      withoutPass(request)
    );
    const current = response.headers.get(DEMO_HEADER);
    if (current !== `pr${pr}-demo`)
      return page(
        `PR #${pr} のデモは今ありません`,
        "<p>まだ用意の途中か、ほかの PR に場所をゆずりました。PR の Demo の実行をやり直すと、もう一度開けます。</p>",
        404
      );
    return response;
  },
} satisfies ExportedHandler<Env>;
