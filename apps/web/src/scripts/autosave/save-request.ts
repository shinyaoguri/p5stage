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
   * 断られた。`message` は API の理由。同じものを送り直しても通らない (`final`) なら、
   * やり直す操作を出さない。
   */
  | {
      readonly kind: "rejected";
      /** API の符号。画面ごとに、続けられる操作を選ぶときに見る。 */
      readonly code?: string | null;
      readonly message: string | null;
      readonly final: boolean;
    };

export type SaveResult =
  { readonly ok: true } | { readonly ok: false; readonly failure: SaveFailure };

/** 返事を待つ上限。ここまで来ないなら、届いていないものとしてやり直す。 */
const TIMEOUT_MS = 30_000;

/** `Retry-After` が無いか読めないときに待つ長さ。 */
const DEFAULT_LIMIT_MS = 60_000;

/** ページを離れても送り切れる (`keepalive`) 本文の大きさ。規格の上限は 64KB。 */
const KEEPALIVE_MAX_BYTES = 60_000;

export const fitsKeepalive = (body: string): boolean =>
  new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES;

/** 1 回送る。投げない。`read` は、通った返事の中身を使うときに渡す。 */
export function saveRequest(
  url: string,
  method: "PATCH" | "POST" | "PUT",
  payload: unknown,
  read?: (response: Response) => Promise<void>
): Promise<SaveResult> {
  const body = JSON.stringify(payload);
  return sendSave(
    url,
    {
      method,
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: fitsKeepalive(body),
    },
    read
  );
}

/** JSON でないもの (模型のファイル) も送る形。 */
export async function sendSave(
  url: string,
  init: RequestInit,
  read?: (response: Response) => Promise<void>
): Promise<SaveResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) await read?.(response);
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
  const { code, message } = await readFailureResponse(response);
  return failed({
    kind: "rejected",
    code,
    message,
    // 受け取れない中身 (400) と、作品の凍結など今の状態との食い違い (409)。
    final: response.status === 400 || response.status === 409,
  });
}

function failed(failure: SaveFailure): SaveResult {
  return { ok: false, failure };
}
