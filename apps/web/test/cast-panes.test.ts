/** 横に並べたパネルの大きさと最小化 (#1402)。 */

import { describe, expect, it } from "vitest";

import {
  besideGap,
  evenPanes,
  readPanes,
  shareAt,
  togglePane,
  withShare,
} from "../src/scripts/cast/pane-sizes";

describe("パネルの大きさ", () => {
  it("境目を動かすと両隣だけが変わり、合計と下限を守る", () => {
    const moved = withShare(evenPanes(3), 0, 0.75);
    expect(moved.sizes).toEqual([1.5, 0.5, 1]);
    expect(shareAt(moved, 0)).toBe(0.75);
    expect(shareAt(withShare(moved, 1, -3), 1)).toBeCloseTo(0.15);
    expect(withShare(moved, 0, NaN)).toBe(moved);
  });

  it("間のパネルを最小化すると、境目はその両側の 2 枚を動かす", () => {
    const layout = togglePane(evenPanes(3), 1);
    expect(besideGap(layout, 0)).toEqual([0, 2]);
    expect(besideGap(layout, 1)).toEqual([0, 2]);
    expect(besideGap(togglePane(layout, 2), 1)).toBeNull();
  });

  it("最後の 1 枚は最小化しない。戻すと前の大きさになる", () => {
    const wide = withShare(evenPanes(3), 1, 0.25);
    const one = togglePane(togglePane(wide, 0), 1);
    expect(togglePane(one, 2)).toBe(one);
    expect(togglePane(togglePane(one, 0), 1)).toEqual(wide);
  });

  it("保存した形を読み、読めないものは均等に並べる", () => {
    const layout = togglePane(withShare(evenPanes(3), 0, 0.3), 2);
    expect(readPanes(JSON.stringify(layout), 3)).toEqual(layout);
    for (const bad of [
      null,
      "x",
      "null",
      "{}",
      JSON.stringify(evenPanes(2)),
      JSON.stringify({ sizes: [1, -1, 1], closed: [false, false, false] }),
      JSON.stringify({ sizes: [1, 1, 1], closed: [true, true, true] }),
    ])
      expect(readPanes(bad, 3)).toEqual(evenPanes(3));
  });
});
