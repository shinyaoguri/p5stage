/**
 * 自動保存の 1 回の送信と、できなかった理由の見分け (#1463 / ADR 1461)。
 *
 * 理由は「次に何が起きるか・何をすればよいか」で分ける。待てば自分でやり直せるものと、
 * 本人が何かするまで通らないものを、見る人が区別できるようにするため。
 */

import { readFailureResponse } from "../legal/terms-required";

export type SaveFailure =
  /** 届かなかった。つながったら自分でやり直す。 */
  | { readonly kind: "offline" }
  /** サーバーの不調。間を空けて自分でやり直す。 */
  | { readonly kind: "server" }
  /** 回数の上限。明ける時刻に自分でやり直す。 */
  | { readonly kind: "limited"; readonly until: number }
  /** ログインが切れた。ログインし直して戻るとやり直す。 */
  | { readonly kind: "loggedOut" }
  /**
   * 断られた。`message` は API の理由。中身が受け取れない (`fixable`) なら、同じものを
   * 送り直しても通らない。
   */
  | {
      readonly kind: "rejected";
      readonly message: string | null;
      readonly fixable: boolean;
    };

export type SaveResult =
  { readonly ok: true } | { readonly ok: false; readonly failure: SaveFailure };

/** 返事を待つ上限。ここまで来ないなら、届いていないものとしてやり直す。 */
const TIMEOUT_MS = 30_000;

/** `Retry-After` が無いか読めないときに待つ長さ。 */
const DEFAULT_LIMIT_MS = 60_000;

/** ページを離れても送り切れる (`keepalive`) 本文の大きさ。規格の上限は 64KB。 */
const KEEPALIVE_MAX_BYTES = 60_000;

/** 1 回送る。投げない。 */
export async function saveRequest(
  url: string,
  method: "PATCH" | "PUT",
  payload: unknown
): Promise<SaveResult> {
  const body = JSON.stringify(payload);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return failed({ kind: "offline" });
  }
  if (response.ok) return { ok: true };
  if (response.status === 401) return failed({ kind: "loggedOut" });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After"));
    const wait = seconds > 0 ? seconds * 1000 : DEFAULT_LIMIT_MS;
    return failed({ kind: "limited", until: Date.now() + wait });
  }
  if (response.status >= 500) return failed({ kind: "server" });
  const { message } = await readFailureResponse(response);
  return failed({
    kind: "rejected",
    message,
    fixable: response.status === 400,
  });
}

function failed(failure: SaveFailure): SaveResult {
  return { ok: false, failure };
}
