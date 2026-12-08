/**
 * 作品の一覧の大きさ (#417 / ADR 0064 追記「一覧」)。DOM に触らない部分だけを置く
 * (単体テストのため)。組み立ては scripts/ui/sketch-grid.ts。
 *
 * 大きさはタイルの最小幅で、列の数は幅から決まる。4 段階の値は tokens.css の
 * `--tile-xs` / `--tile-s` / `--tile-m` / `--tile-l`。
 *
 * 選んだ大きさは端末ごとに `localStorage` に覚える (作品ページの表示モード = ADR 0052 と
 * 同じ作り)。アカウントには保存しない。URL の指定も持たない — 見る人の好みで、
 * 共有して相手に押しつけるものではないため。
 */

export const SKETCH_GRID_SIZES = ["xs", "s", "m", "l"] as const;

export type SketchGridSize = (typeof SKETCH_GRID_SIZES)[number];

export const DEFAULT_SKETCH_GRID_SIZE: SketchGridSize = "s";

/** `localStorage` のキー。 */
export const SKETCH_GRID_SIZE_STORAGE_KEY = "p5stage:sketch-grid-size";

/** 切り替えに出す名前。並びは小さい順。 */
export const SKETCH_GRID_SIZE_LABELS: Readonly<Record<SketchGridSize, string>> =
  {
    xs: "極小",
    s: "小",
    m: "中",
    l: "大",
  };

export function isSketchGridSize(value: unknown): value is SketchGridSize {
  return (
    typeof value === "string" &&
    (SKETCH_GRID_SIZES as readonly string[]).includes(value)
  );
}

/**
 * 覚えた値から大きさを決める。正しい値のときだけ採る (古い値や手で書き換えた値で、
 * どれでもない形にならない)。
 */
export function resolveSketchGridSize(stored: string | null): SketchGridSize {
  return isSketchGridSize(stored) ? stored : DEFAULT_SKETCH_GRID_SIZE;
}
