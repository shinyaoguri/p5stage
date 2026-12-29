/**
 * PR のデモの入口 (#1607 / ADR 1607)。`pr<番号>-demo.p5stage.org` と、その実行環境・Cast・素材のホストを受け、
 * PR の場所の Worker へ渡す。
 *
 * リポジトリは公開で、URL は誰でも読める。合言葉を入れた人の通行証が無い要求は、場所の Worker を
 * 起こさずにここで断る。通行証の Cookie は `p5stage.org` の下のどのホストにも届くので、実行環境や Cast も
 * 同じに扱う。例外は Cookie を付けずに読まれる素材と preflight だけで、IP ごとに数を絞る。
 */
import {
  DEMO_HEADER,
  closedRobotsTxt,
  demoSlot,
  robotsResponse,
} from "@p5stage/shared";

import {
  PASS_COOKIE,
  issuePass,
  passCookie,
  readPass,
  samePhrase,
} from "./pass";

const HOST =
  /^((?:preview|cast|assets|[sc]-[a-z2-7]{26})-)?pr([1-9]\d{0,6})-demo\.p5stage\.org$/;
const LOGIN_PATH = "/_demo/login";
/** 作品が `fetch` で読む素材。中身のハッシュが名前なので、知らない人には当てられない。 */
const ASSET_PATH = /^\/a\/[0-9a-f]{64}\/[^/]+$/;

const page = (title: string, body: string, status: number) =>
  new Response(
    `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>body{max-width:32rem;margin:4rem auto;padding:0 1rem;font-family:system-ui,sans-serif;line-height:1.7}input,button{font:inherit;padding:.5rem}</style>
</head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      },
    }
  );

function loginPage(pr: string, wrong: boolean): Response {
  return page(
    `PR #${pr} のデモ`,
    `${wrong ? "<p>合言葉が違います。</p>" : ""}
<form method="post" action="${LOGIN_PATH}">
<input type="text" name="username" value="demo" autocomplete="username" hidden>
<label>合言葉 <input type="password" name="phrase" autocomplete="current-password" required autofocus></label>
<button>開く</button>
</form>`,
    wrong ? 403 : 401
  );
}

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

const isLogin = (url: URL) => url.pathname === LOGIN_PATH;

async function login(
  request: Request,
  env: Env,
  pr: string
): Promise<Response> {
  if (await limited(request, env.LOGIN_RATE_LIMITER))
    return page(
      "少し待ってください",
      "<p>1 分後にもう一度お試しください。</p>",
      429
    );

  // 合言葉 1 つに足りる大きさを超える本文は読まない。
  if (Number(request.headers.get("Content-Length") ?? Infinity) > 1024)
    return new Response(null, { status: 413 });
  const form = await request.formData();
  if (!(await samePhrase(form.get("phrase"), env.DEMO_PASSPHRASE)))
    return loginPage(pr, true);
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/",
      "Set-Cookie": passCookie(
        await issuePass(env.DEMO_PASSPHRASE, Date.now())
      ),
      "Cache-Control": "no-store",
    },
  });
}

/** 通行証は PR のコードに渡さない。 */
function withoutPass(request: Request): Request {
  const cookies = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie && !cookie.startsWith(`${PASS_COOKIE}=`));
  const headers = new Headers(request.headers);
  if (cookies.length > 0) headers.set("Cookie", cookies.join("; "));
  else headers.delete("Cookie");
  // ログインの 302 を、ここで追わずにブラウザへ返す。
  return new Request(request, { headers, redirect: "manual" });
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const match = HOST.exec(url.hostname);
    if (match === null || url.protocol !== "https:")
      return new Response(null, { status: 404 });
    const [, role, pr = ""] = match;

    if (url.pathname === "/robots.txt")
      return robotsResponse(closedRobotsTxt());
    if (!env.DEMO_PASSPHRASE) return new Response(null, { status: 503 });
    if (!(await readPass(request, env.DEMO_PASSPHRASE, Date.now()))) {
      if (isOpen(request, url, role)) {
        if (await limited(request, env.OPEN_RATE_LIMITER))
          return new Response(null, { status: 429 });
      } else if (role !== undefined || !isLogin(url)) {
        return new Response(null, { status: 403 });
      } else {
        return request.method === "POST"
          ? login(request, env, pr)
          : loginPage(pr, false);
      }
    } else if (role === undefined && isLogin(url)) {
      return Response.redirect(`${url.origin}/`, 303);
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
