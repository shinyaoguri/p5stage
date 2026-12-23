/**
 * Cast を、この環境で提供しているか (#1203 / ADR 0081 の追記・1135・1145)。
 *
 * Cast の画面から呼ぶ本体の API は、API ごとではなく middleware がここで 1 度に断る。#673 が足す
 * API にも同じ条件が付くので、付け忘れが起きない。所有権・公開範囲などの検査は各 API に残す。
 */

import { jsonError } from "../http/api";
import { castOffered } from "../release/access";
import { trustedCastOrigin } from "./cast-origin";

/**
 * Cast を閉じている間も、Cast の画面から通す API。誰としてログインしているかの確認とログアウト。
 * 上演の終了を記録する API を足すなら、ここにも足す (終了は段階によらず残す)。
 */
const ALWAYS_OPEN: ReadonlySet<string> = new Set([
  "/api/auth/session",
  "/api/auth/logout",
]);

/** Cast の画面から来た API の要求を、提供していなければ断る。通してよければ null。 */
export function castApiUnavailable(
  request: Request,
  url: URL
): Response | null {
  if (ALWAYS_OPEN.has(url.pathname) || castOffered(request)) return null;
  return jsonError(403, "cast_unavailable", "この環境では Cast を使えません");
}

/** 本体の画面に出す、Cast への入口のオリジン。設定が無い・提供していなければ null。 */
export function castEntryOrigin(request: Request): string | null {
  return castOffered(request)
    ? trustedCastOrigin(new URL(request.url).origin)
    : null;
}
