/**
 * GitHub のログインで、持ち主かどうかを確かめる (#1617 / ADR 1617)。
 *
 * OAuth アプリに登録できる戻り先は決まったホストだけなので、どの PR から始めても `LOGIN_HOST` に戻し、
 * そこから元の PR へ送る。スコープは求めない。受け取ったトークンは、数値 ID を 1 度読んだら捨てる。
 */
import { page } from "./page";
import {
  CALLBACK_PATH,
  LOGIN_HOST,
  LOGIN_PATH,
  issuePass,
  passCookie,
} from "./pass";

const REDIRECT_URI = `https://${LOGIN_HOST}${CALLBACK_PATH}`;
/** 始めたブラウザに戻ってきたことを確かめる PKCE の検証値。 */
const VERIFIER_COOKIE = "__Secure-p5stage-demo-login";

const verifierCookie = (value: string, seconds: number) =>
  `${VERIFIER_COOKIE}=${value}; Domain=p5stage.org; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const challengeOf = async (verifier: string) =>
  base64url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
    )
  );

export async function startLogin(
  pr: string,
  clientId: string
): Promise<Response> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = await challengeOf(verifier);
  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    state: `${pr}.${challenge}`,
    code_challenge: challenge,
    code_challenge_method: "S256",
    allow_signup: "false",
  }).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      "Set-Cookie": verifierCookie(verifier, 600),
      "Cache-Control": "no-store",
    },
  });
}

/** 認可コードの持ち主の数値 ID。GitHub が断ったら null。 */
async function viewerId(
  code: string,
  verifier: string,
  env: Env
): Promise<number | null> {
  const exchanged = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  if (!exchanged.ok) return null;
  // GitHub は失敗も 200 で返すので、トークンがあるかで見る。
  const { access_token: token } = await exchanged.json<{
    access_token?: unknown;
  }>();
  if (typeof token !== "string") return null;
  const user = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "p5stage",
    },
  });
  if (!user.ok) return null;
  const { id } = await user.json<{ id?: unknown }>();
  return typeof id === "number" ? id : null;
}

export async function finishLogin(
  request: Request,
  url: URL,
  env: Env
): Promise<Response> {
  const [, pr, challenge] =
    /^([1-9]\d{0,6})\.([\w-]{43})$/.exec(url.searchParams.get("state") ?? "") ??
    [];
  const [, verifier] =
    new RegExp(`(?:^|;\\s*)${VERIFIER_COOKIE}=([\\w-]{43})(?:;|$)`).exec(
      request.headers.get("Cookie") ?? ""
    ) ?? [];
  const code = url.searchParams.get("code");
  const retry =
    pr === undefined
      ? ""
      : `<p><a href="https://pr${pr}-demo.p5stage.org${LOGIN_PATH}">もう一度ログインする</a></p>`;
  if (!verifier || !code || (await challengeOf(verifier)) !== challenge)
    return page("ログインできませんでした", retry, 403);

  const id = await viewerId(code, verifier, env);
  if (id === null) return page("ログインできませんでした", retry, 403);
  if (String(id) !== env.OWNER_GITHUB_ID)
    return page(
      "このアカウントでは開けません",
      "<p>PR のデモは、リポジトリの持ち主だけが開けます。</p>",
      403
    );
  const headers = new Headers({
    Location: `https://pr${pr}-demo.p5stage.org/`,
    "Cache-Control": "no-store",
  });
  headers.append(
    "Set-Cookie",
    passCookie(await issuePass(env.GITHUB_CLIENT_SECRET, Date.now()))
  );
  headers.append("Set-Cookie", verifierCookie("", 0));
  return new Response(null, { status: 303, headers });
}
