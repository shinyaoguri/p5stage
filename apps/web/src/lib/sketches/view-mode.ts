/**
 * 作品ページの表示モードの決め方 (#321 / ADR 0052)。DOM に触らない部分だけを置く
 * (単体テストのため)。組み立ては scripts/sketch/sketch-view-mode.ts。
 */

export const SKETCH_VIEW_MODES = ["read", "interact", "split"] as const;

export type SketchViewMode = (typeof SKETCH_VIEW_MODES)[number];

export const DEFAULT_SKETCH_VIEW_MODE: SketchViewMode = "interact";

/** `localStorage` のキー。 */
export const SKETCH_VIEW_MODE_STORAGE_KEY = "p5stage:sketch-view-mode";

/** URL の問い合わせのキー (`?view=split`)。 */
export const SKETCH_VIEW_MODE_PARAM = "view";

function isSketchViewMode(value: unknown): value is SketchViewMode {
  return (
    typeof value === "string" &&
    (SKETCH_VIEW_MODES as readonly string[]).includes(value)
  );
}

/**
 * 表示モードを決める。URL の指定 → 覚えた値 → 既定。どちらも正しい値のときだけ採る
 * (古い値や手で書き換えた URL で、どれでもない形にならない)。
 */
export function resolveSketchViewMode(
  search: string,
  stored: string | null
): SketchViewMode {
  const fromUrl = new URLSearchParams(search).get(SKETCH_VIEW_MODE_PARAM);
  if (isSketchViewMode(fromUrl)) return fromUrl;
  if (isSketchViewMode(stored)) return stored;
  return DEFAULT_SKETCH_VIEW_MODE;
}
