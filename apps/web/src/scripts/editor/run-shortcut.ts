/**
 * 実行ショートカット (⌘/Ctrl+Enter) の判定。
 *
 * Monaco の `KeyMod.CtrlCmd` は mac で ⌘ にだけ割り当たり物理 Ctrl に反応しないため、
 * キーバインドではなく keydown を直接見て全 OS で両方の修飾を受け付ける
 * (移植元 canvastage と同じ判断)。判定だけを純関数にして、IME の除外を
 * ブラウザ無しで検証できるようにしている。
 */

import { type ImeKeyEvent, isImeComposing } from "./ime";

/** 判定に使う keydown の部分集合 (KeyboardEvent はこれを満たす)。 */
export interface RunShortcutEvent extends ImeKeyEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

/**
 * この keydown が「実行」か。
 *
 * IME 変換中の Enter は候補の確定であって実行ではないので弾く。
 */
export function isRunShortcut(event: RunShortcutEvent): boolean {
  if (isImeComposing(event)) return false;
  if (event.key !== "Enter") return false;
  return event.ctrlKey || event.metaKey;
}
