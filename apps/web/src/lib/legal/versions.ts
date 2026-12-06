/**
 * 利用規約・プライバシーポリシーの版 (#290 / ADR 0044 決定 1)。
 *
 * **版が `null` の間は、どちらも出さない**。ページは 404、フッターにもリンクを載せず、
 * 規約への同意も求めない。main へのマージがそのまま本番のデプロイになるので、
 * 叩き台の文面に同意を求め始めないためにこうしている。
 *
 * 文面が確定したら、人が出す PR でここに版 (公開する日付の文字列。例 `"2027-01-15"`) を
 * 入れて有効にする。規約の版を上げると、全員にもう一度同意を求める
 * (同意の記録は版ごとに持つ — `terms_acceptances`)。ポリシーの版は示すだけで、
 * 上げても同意は求めない。
 *
 * ここには env にも D1 にも触らない純ロジックだけを置く (単体テストから読めるように)。
 * env の上書きを読むのは `config.ts`。
 */

/** 利用規約の版。`null` は未公開。 */
export const TERMS_VERSION: string | null = null;

/** プライバシーポリシーの版。`null` は未公開。 */
export const PRIVACY_VERSION: string | null = null;

/**
 * コードの定数と env の上書きから、効いている版を決める。
 *
 * 上書き (`TERMS_VERSION` / `PRIVACY_VERSION` の env) は **E2E 専用**で、版を入れた状態で
 * 通しを回すためにある。本番の `wrangler.jsonc` には置かない (`GITHUB_TEST_ORIGIN` と同じ扱い)。
 * 空文字・空白だけは未設定として扱う (`--var NAME:` の書き損じで有効にならないように)。
 */
export function resolveLegalVersion(
  constant: string | null,
  override: string | undefined
): string | null {
  const fromEnv = override?.trim();
  if (fromEnv) return fromEnv;
  const fromCode = constant?.trim();
  return fromCode ? fromCode : null;
}
