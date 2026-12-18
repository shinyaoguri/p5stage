import { describe, expect, it } from "vitest";
import { entryOffset } from "../src/lib/sketches/card-entry";

describe("白枠の起点 (左上から時計回りに一辺を 1 とする)", () => {
  const rect = { left: 20, top: 10, width: 100, height: 100 };
  it.each([
    [45, 0, 45, 60, 0.25],
    [135, 35, 65, 35, 1.25],
    [95, 140, 95, 30, 2.25],
    [0, 35, 75, 35, 3.75],
    [0, -10, 60, 50, 0],
    [140, 130, 80, 70, 2],
    // 斜めに深く入ったとき、現在地に最も近い辺ではなく軌跡との交点を取る。
    [0, 10, 100, 90, 3.84],
    [0, -50, 100, 70, 0.3],
  ])("(%i,%i) → (%i,%i) は %f", (x, y, toX, toY, expected) => {
    expect(entryOffset(rect, { x: toX, y: toY }, { x, y })).toBeCloseTo(
      expected
    );
  });
  it("最初の移動で直前の点がなければ最寄りの辺を使う", () => {
    expect(entryOffset(rect, { x: 100, y: 107 })).toBeCloseTo(2.2);
  });
  it("直前の座標がすでに境界上ならそこから始める", () => {
    expect(entryOffset(rect, { x: 115, y: 76 }, { x: 20, y: 45 })).toBeCloseTo(
      3.65
    );
  });
});
