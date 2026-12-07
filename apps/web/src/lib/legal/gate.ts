/**
 * 規約への同意を求めるかの判断 (#290 / ADR 0045)。
 *
 * 作品を生む・外へ出す書き込み (保存・派生・Gist の取り込み・スタジオに出す) の API と、
 * OAuth のコールバックが共有する。env にも D1 にも触らない純ロジックだけを置き、
 * 同意の有無は呼び出し側が関数で渡す (単体テストから読めるように)。
 */

/** 同意が要ることを示す API のエラーの code。エディタはこれを見て同意のダイアログを出す。 */
export const TERMS_REQUIRED_ERROR = "terms_required";

/** 同意が要るときの 403 の本文。`version` は同意を求めている今の版。 */
export interface TermsRequiredBody {
  readonly error: typeof TERMS_REQUIRED_ERROR;
  readonly message: string;
  readonly version: string;
}

/**
 * まだ同意していない、今の規約の版を返す。同意を求めないなら `null`。
 *
 * 版が `null` (未公開) のときは同意の有無を引かない — 規約を出していない間は、
 * 1 件の問い合わせも足さずに素通しする。
 */
export async function pendingTermsVersion(
  version: string | null,
  hasAccepted: (version: string) => Promise<boolean>
): Promise<string | null> {
  if (version === null) return null;
  return (await hasAccepted(version)) ? null : version;
}

/** 同意が要るときの 403 の本文を作る。 */
export function termsRequiredBody(version: string): TermsRequiredBody {
  return {
    error: TERMS_REQUIRED_ERROR,
    message: "利用規約への同意が必要です",
    version,
  };
}
