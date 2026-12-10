/**
 * 作品ページの表示モードの決め方 (#321 / ADR 0052 → #466 / ADR 0079)。DOM に触らない
 * 部分だけを置く (単体テストのため)。組み立ては scripts/sketch/sketch-view-mode.ts。
 *
 * - `work` (作品): 作品だけを全面に描く。コードは出さない。既定
 * - `overlay` (重ね): コードを影付きの文字で作品に重ね、スクロール・選択を受ける
 * - `split` (分ける): コードと作品を並べる
 */

export const SKETCH_VIEW_MODES = ["work", "overlay", "split"] as const;

export type SketchViewMode = (typeof SKETCH_VIEW_MODES)[number];

export const DEFAULT_SKETCH_VIEW_MODE: SketchViewMode = "work";

/** `localStorage` のキー。 */
export const SKETCH_VIEW_MODE_STORAGE_KEY = "p5stage:sketch-view-mode";

/** URL の問い合わせのキー (`?view=split`)。 */
export const SKETCH_VIEW_MODE_PARAM = "view";

/**
 * ADR 0052 の頃の値の読み替え。覚えた値と、共有済みの `?view=` のリンクを生かす。
 *
 * - `interact` (重ね・操作 — コードを薄く被せて作品を触る) → 作品を触るための形なので `work`
 * - `read` (重ね・読む) → 同じ振る舞いの `overlay`
 */
const LEGACY_SKETCH_VIEW_MODES: Readonly<Record<string, SketchViewMode>> = {
  interact: "work",
  read: "overlay",
};

/** 今の値か、読み替えられる古い値なら、今の値で返す。どれでもなければ null。 */
function toSketchViewMode(value: string | null): SketchViewMode | null {
  if (value === null) return null;
  if ((SKETCH_VIEW_MODES as readonly string[]).includes(value)) {
    return value as SketchViewMode;
  }
  return Object.hasOwn(LEGACY_SKETCH_VIEW_MODES, value)
    ? (LEGACY_SKETCH_VIEW_MODES[value] ?? null)
    : null;
}

/**
 * 表示モードを決める。URL の指定 → 覚えた値 → 既定。どちらも正しい値のときだけ採る
 * (手で書き換えた URL で、どれでもない形にならない)。
 */
export function resolveSketchViewMode(
  search: string,
  stored: string | null
): SketchViewMode {
  const fromUrl = toSketchViewMode(
    new URLSearchParams(search).get(SKETCH_VIEW_MODE_PARAM)
  );
  if (fromUrl !== null) return fromUrl;
  return toSketchViewMode(stored) ?? DEFAULT_SKETCH_VIEW_MODE;
}
