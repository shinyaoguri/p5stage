/**
 * IME (日本語などの変換入力) の変換中かの判定。
 *
 * 変換中の Enter は候補の確定、Escape は変換の取り消しで、アプリの操作ではない。
 * keydown を自前で受ける箇所 (実行ショートカット・ファイル名の入力) が同じ判定を使うよう
 * ここに寄せ、ブラウザ無しで検証できる純関数にしてある。
 */

/** 判定に使う keydown の部分集合 (KeyboardEvent はこれを満たす)。 */
export interface ImeKeyEvent {
  readonly isComposing: boolean;
  /** 旧 API の keyCode。IME 変換中は 229 が入る。 */
  readonly keyCode: number;
}

/** IME 変換中を示す旧 keyCode。isComposing が立たないブラウザの取りこぼし対策。 */
const IME_KEY_CODE = 229;

/** この keydown が IME の変換中に押されたものか。 */
export function isImeComposing(event: ImeKeyEvent): boolean {
  return event.isComposing || event.keyCode === IME_KEY_CODE;
}
