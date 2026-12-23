import { checkOrigins } from "@p5stage/shared";

function refuse(status: number): Response {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/** Beta は本番と同じ OAuth アプリと、同じ値の secret を使う (ADR 1214)。 */
export function clientSecretName(environment: unknown): string {
  if (environment === "dev") return "DEV_GITHUB_CLIENT_SECRET";
  if (environment === "beta" || environment === undefined)
    return "GITHUB_CLIENT_SECRET";
  throw new Error("不明な配信環境です");
}

/** Worker の入口と、認証後の操作判定で同じ接続先・認証設定を照合する。 */
export function webEnvironment(values: Record<string, unknown>) {
  const environment = checkOrigins(values, "web");
  if (environment !== "dev" && environment !== "beta") return environment;

  const clientId = values.GITHUB_CLIENT_ID;
  const secret = values[clientSecretName(environment)];
  if (
    typeof clientId !== "string" ||
    !clientId.trim() ||
    clientId.startsWith("UNPROVISIONED") ||
    typeof secret !== "string" ||
    !secret.trim() ||
    // Dev に本番の secret が入っていたら、使わなくても止める。
    (environment === "dev" && values.GITHUB_CLIENT_SECRET !== undefined) ||
    values.PUBLIC_STATS_ORIGIN !== "" ||
    values.PUBLIC_CF_WEB_ANALYTICS_TOKEN !== ""
  )
    return null;

  return environment;
}

/** Astro のルーティング、Cookie の読み取り、共有キャッシュの手前で止める。 */
export function blockUnreleasedRequest(
  request: Request,
  values: Record<string, unknown>
): Response | null {
  const environment = webEnvironment(values);
  if (environment === null) return refuse(503);
  const url = new URL(request.url);
  if (environment === "local") {
    return /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/.test(
      url.hostname
    )
      ? null
      : refuse(404);
  }
  // Dev の本体で誰を通すかは、続く `release/dev-gate.ts` がセッションから決める (#1189)。
  if (environment === "production" || environment === "dev") {
    return [
      values.PUBLIC_WEB_ORIGIN,
      values.PUBLIC_CAST_ORIGIN,
      values.PUBLIC_ASSETS_ORIGIN,
    ].includes(url.origin)
      ? null
      : refuse(404);
  }

  // Beta は開設して機能別の検証が済むまで、認証の往復とログアウトだけ。素材・Cast も直接は配らない。
  if (url.origin !== values.PUBLIC_WEB_ORIGIN) return refuse(404);
  if (
    request.method === "GET" &&
    (url.pathname === "/api/auth/login" ||
      url.pathname === "/api/auth/callback")
  )
    return null;
  if (request.method === "POST" && url.pathname === "/api/auth/logout")
    return null;
  return refuse(404);
}
