/**
 * ログイン直後の行き先 (#290 / ADR 0045)。
 *
 * 今の規約の版に同意していない人は、OAuth のコールバックから戻り先へ直接は返さず、
 * 同意の画面 (`/terms/accept`) を挟む。戻り先は `next` に載せて同意の画面へ渡し、
 * 同意の画面は同意の後にそこへ送る。
 *
 * 同意の画面は `next` を `sanitizeReturnTo` に通す。ここへ渡す `returnTo` も
 * 呼び出し側で同じ検査を通した値 (か既定の戻り先) なので、同意の画面を経ても値は
 * 変わらない。
 */

import { splitLocale } from "../i18n/locale";
import { NEXT_PARAM } from "../session/return-to";

/** 規約への同意の画面。 */
export const TERMS_ACCEPT_PATH = "/terms/accept";

/** 解釈の基準にするだけの仮のオリジン (`return-to.ts` と同じ使い方)。 */
const PROBE_ORIGIN = "https://after-login.invalid";

/** 戻り先の画面のパスと言語。画面でなければ null。 */
const screenOf = (path: string) =>
  splitLocale(new URL(path, PROBE_ORIGIN).pathname);

/**
 * ログイン直後に送る先を決める。
 *
 * @param returnTo 検査済みの戻り先 (`sanitizeReturnTo` を通した値か既定の戻り先)
 * @param pendingVersion まだ同意していない今の規約の版 (`pendingTermsVersion` の結果)。
 *   `null` なら同意を求めない
 */
export function afterLoginPath(
  returnTo: string,
  pendingVersion: string | null
): string {
  if (pendingVersion === null) return returnTo;
  // 同意の画面からログインした人は、そのまま同意の画面へ戻す (`next` を二重に包まない)。
  const screen = screenOf(returnTo);
  if (screen?.pathname === TERMS_ACCEPT_PATH) return returnTo;
  // 尋ねる画面も、戻り先と同じ言語で出す。
  return `${screen?.base ?? ""}${TERMS_ACCEPT_PATH}?${new URLSearchParams({ [NEXT_PARAM]: returnTo })}`;
}
