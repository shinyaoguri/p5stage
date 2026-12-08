/**
 * 「利用規約への同意が要る」と断られたときの、クライアント側の段取り (#290 / ADR 0045)。
 *
 * 作品を生む書き込み (保存・派生・Gist の取り込み・スタジオに出す) は、今の版の規約に同意していない
 * 人を 403 `terms_required` で断る。断られた操作は**同意してもらってから同じ操作をやり直す**。
 * 入口ごとに応答の読み方とやり直しの回数がばらけないよう、ここに集める。
 *
 * DOM に触らない (ダイアログは `terms-dialog.ts`)。単体テストから読めるように、
 * 同意を尋ねる関数は呼び出し側から渡す。
 */

import { TERMS_REQUIRED_ERROR } from "../../lib/legal/gate";

/** 同意を記録するエンドポイント (`POST { version }` → 204)。 */
export const TERMS_ACCEPTANCES_URL = "/api/terms/acceptances";

/** 失敗の応答本文のうち、ここで読むもの (`jsonError` の形 + 同意が要るときの `version`)。 */
export interface ApiFailure {
  /** エラーの種類 (`error`)。読めなければ null。 */
  readonly code: string | null;
  /** 利用者に見せる文言 (`message`)。読めなければ null。 */
  readonly message: string | null;
  /** 同意を求めている規約の版。`terms_required` 以外では null。 */
  readonly termsVersion: string | null;
}

/** 失敗の応答本文を読む。形が違っても投げず、読めたところだけを返す。 */
export function readApiFailure(body: unknown): ApiFailure {
  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const code =
    typeof record.error === "string" && record.error !== ""
      ? record.error
      : null;
  const message =
    typeof record.message === "string" && record.message !== ""
      ? record.message
      : null;
  // 版が読めない `terms_required` は、同意しようがない (何の版に同意するか分からない)。
  // ふつうの失敗として文言だけを見せる。
  const version =
    code === TERMS_REQUIRED_ERROR &&
    typeof record.version === "string" &&
    record.version.trim() !== ""
      ? record.version
      : null;
  return { code, message, termsVersion: version };
}

/** 応答の本文を読んで `readApiFailure` に掛ける。本文が JSON でなくても投げない。 */
export async function readFailureResponse(
  response: Response
): Promise<ApiFailure> {
  return readApiFailure(await response.json().catch(() => null));
}

/**
 * 操作を試し、同意が要ると断られたら同意を尋ねて**一度だけ**やり直す。
 *
 * - `versionOf` は結果から「同意を求めている版」を読む (要らなければ null)
 * - 同意してもらえなかった (やめた・記録に失敗した) ら、断られた結果をそのまま返す
 * - やり直しは 1 回きり。同意した直後にまた断られるのはサーバ側の食い違いで、
 *   尋ね直しても輪になるだけなので、2 度目の結果はそのまま返す
 */
export async function retryAfterTerms<T>(
  attempt: () => Promise<T>,
  versionOf: (result: T) => string | null,
  confirm: (version: string) => Promise<boolean>
): Promise<T> {
  const first = await attempt();
  const version = versionOf(first);
  if (version === null) return first;
  if (!(await confirm(version))) return first;
  return attempt();
}

/** 同意の記録の結果。失敗なら見せる文言を持つ。 */
export type AcceptResult =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

/**
 * 規約のその版への同意を記録する。投げない (失敗は文言にして返す)。
 *
 * 版が無効になっていた (`terms_disabled` — 規約を取り下げた直後) ときは成功として扱う。
 * 同意を求めない状態なので、断られた操作はそのままやり直せば通る。
 */
export async function acceptTerms(version: string): Promise<AcceptResult> {
  let response: Response;
  try {
    response = await fetch(TERMS_ACCEPTANCES_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version }),
    });
  } catch {
    return {
      ok: false,
      message: "同意を記録できませんでした。接続を確認してください",
    };
  }
  if (response.ok) return { ok: true };

  const failure = await readFailureResponse(response);
  if (response.status === 404 && failure.code === "terms_disabled") {
    return { ok: true };
  }
  if (response.status === 401) {
    return {
      ok: false,
      message: "ログインが切れました。ログインし直してください",
    };
  }
  if (response.status === 409) {
    // 見ていた規約の後で版が上がった。古い文面への同意を新しい版に数えない。
    return {
      ok: false,
      message:
        "利用規約が改訂されました。ページを読み込み直して、新しい規約をご確認ください",
    };
  }
  return {
    ok: false,
    message:
      failure.message ?? `同意を記録できませんでした (${response.status})`,
  };
}
