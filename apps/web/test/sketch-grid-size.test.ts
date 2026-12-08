/**
 * 一覧の大きさの決め方 (#417)。覚えた値が正しければそれ、無ければ小。
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_SKETCH_GRID_SIZE,
  SKETCH_GRID_SIZES,
  SKETCH_GRID_SIZE_LABELS,
  resolveSketchGridSize,
} from "../src/lib/sketches/grid-size";

describe("resolveSketchGridSize", () => {
  it("何も覚えていなければ小", () => {
    expect(DEFAULT_SKETCH_GRID_SIZE).toBe("s");
    expect(resolveSketchGridSize(null)).toBe("s");
  });

  it("覚えた値を使う", () => {
    for (const size of SKETCH_GRID_SIZES) {
      expect(resolveSketchGridSize(size)).toBe(size);
    }
  });

  it("正しくない値は採らず、小に戻す", () => {
    expect(resolveSketchGridSize("")).toBe("s");
    expect(resolveSketchGridSize("XL")).toBe("s");
    expect(resolveSketchGridSize("L")).toBe("s");
    expect(resolveSketchGridSize("toString")).toBe("s");
  });

  it("4 段階に、小さい順で名前がある", () => {
    expect(SKETCH_GRID_SIZES).toEqual(["xs", "s", "m", "l"]);
    expect(SKETCH_GRID_SIZES.map((s) => SKETCH_GRID_SIZE_LABELS[s])).toEqual([
      "極小",
      "小",
      "中",
      "大",
    ]);
  });
});
