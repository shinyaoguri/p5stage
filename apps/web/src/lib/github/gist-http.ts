/**
 * GitHub 起因の失敗を HTTP に移す (Phase 2-3 / 2-6)。
 *
 * 種類ごとに分けるのは、利用者の次の一手が違うため (ログインし直す / 待つ / 直す)。
 * 中身の分からない 500 にまとめると、どれも「もう一度試す」しかなくなる。
 *
 * Gist を叩く経路が保存と取り込みの 2 つになったので、対応表をここに 1 つ置く。
 * 分かれていると、片方だけ 502 のままといったずれが静かに入る。
 */

import { jsonError } from "../http/api";

import { apiErrorInEnglish } from "../i18n/api-errors";
import type { Locale } from "../i18n/locale";

import type { GistError, GistErrorKind } from "./gist";

const ENGLISH_CODES: Readonly<Record<GistErrorKind, string>> = {
  auth: "github_auth",
  rate_limit: "github_rate_limit",
  rejected: "github_rejected",
  not_found: "gist_not_found",
  api: "github_unavailable",
  network: "github_unavailable",
};

/** 画面に直接出すときの文。英語は、同じ失敗を API が返すときと同じ文にする。 */
export function gistErrorMessage(error: GistError, locale: Locale): string {
  if (locale === "ja") return error.message;
  return apiErrorInEnglish(ENGLISH_CODES[error.kind]) ?? "";
}

/**
 * @param notFound 404 だったときに返す応答。「Gist が無い」の意味が経路によって違う
 *   ため差し替えられるようにしてある — 取り込みなら「その URL の Gist が無い」(404)。
 *   保存のエンドポイント (`files.ts`) は 404 をここへ渡さず、確かめ直したうえで作品を
 *   凍結する (ADR 0026)。既定の応答はそこへ届かなかった 404 の受け皿。
 */
export function fromGistError(
  error: GistError,
  notFound: Response = jsonError(
    502,
    "github_unavailable",
    "GitHub から Gist を読めませんでした"
  )
): Response {
  switch (error.kind) {
    case "auth":
      return jsonError(401, "github_auth", error.message);
    case "rate_limit": {
      // クライアントはこの秒数が過ぎるまで送らない (#705、`sketch-saver.ts`)。
      const response = jsonError(429, "github_rate_limit", error.message);
      if (error.retryAfterSeconds !== null) {
        response.headers.set("Retry-After", String(error.retryAfterSeconds));
      }
      return response;
    }
    case "rejected":
      return jsonError(422, "github_rejected", error.message);
    case "not_found":
      return notFound;
    default:
      return jsonError(502, "github_unavailable", error.message);
  }
}
