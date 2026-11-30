/**
 * 分割表示の比率 (#182 / ADR 0032)。DOM に触れない計算だけを置く。
 *
 * 比率は**エディタ側の幅の割合**。範囲と既定は設定の宣言 (`splitRatio`) が正本で、
 * ここはそれを引くだけにする — 仕切りのドラッグと保存値の検証で範囲が食い違うと、
 * ドラッグで置けた位置がリロードで動く。
 */

import { SETTING_DEFS } from "../settings/definitions";

const RATIO = SETTING_DEFS.splitRatio;

// 宣言は `as const` なので、型を数に広げておく (リテラル型のままだと代入できない)。
export const SPLIT_RATIO_MIN: number = RATIO.min;
export const SPLIT_RATIO_MAX: number = RATIO.max;
export const SPLIT_RATIO_DEFAULT: number = RATIO.default;

/** 矢印キー 1 回で動かす量。 */
const KEY_STEP = 0.02;

/** 範囲に収める。数でないものは既定へ倒す。 */
export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_RATIO_DEFAULT;
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, ratio));
}

/**
 * ポインタの位置から比率を出す。基準は編集画面の器 (`#editor-root`) の横幅で、
 * window ではない (器が画面の一部になっても狂わない)。幅が無ければ既定。
 */
export function ratioAtPointer(
  clientX: number,
  box: { readonly left: number; readonly width: number }
): number {
  if (!(box.width > 0)) return SPLIT_RATIO_DEFAULT;
  return clampSplitRatio((clientX - box.left) / box.width);
}

/**
 * 仕切りにフォーカスがあるときのキー操作。動かすキーでなければ null。
 *
 * 左右の矢印で少しずつ、Home / End で端まで (WAI-ARIA の window splitter の作法)。
 */
export function ratioAfterKey(ratio: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft":
      return clampSplitRatio(ratio - KEY_STEP);
    case "ArrowRight":
      return clampSplitRatio(ratio + KEY_STEP);
    case "Home":
      return SPLIT_RATIO_MIN;
    case "End":
      return SPLIT_RATIO_MAX;
    default:
      return null;
  }
}
