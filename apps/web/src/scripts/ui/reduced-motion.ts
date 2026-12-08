/**
 * 動きを減らす設定 (`prefers-reduced-motion: reduce`) の判定。
 *
 * ADR 0064 追記「動き」: この設定では、どの動きも省いてすぐ出す。判定が画面ごとに
 * 書き散らされていたので、1 か所に置く。**呼ぶたびに今の設定を読む** — 開いたまま
 * 設定を切り替えても、次に動かすときから従う。
 *
 * 設定の変化を購読して止めに行くもの (`card-motion.ts` の動くサムネイル) は、
 * `matchMedia` の結果をそのまま持つ。
 */

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function prefersReducedMotion(): boolean {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}
