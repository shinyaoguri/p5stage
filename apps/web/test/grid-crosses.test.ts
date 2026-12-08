/**
 * 一覧の交点の十字 (#417)。並んだ位置から、4 つの作品が接する点だけに打つ。
 */

import { describe, expect, it } from "vitest";

import {
  crossPolygon,
  crossesPath,
  gridCrossPoints,
  type TileRect,
} from "../src/lib/sketches/grid-crosses";

/** `count` 枚を `columns` 列で並べる (タイル `size`・間 `gap`)。グリッドと同じ並び。 */
function layout(
  count: number,
  columns: number,
  size = 100,
  gap = 2
): TileRect[] {
  return Array.from({ length: count }, (_, i) => ({
    x: (i % columns) * (size + gap),
    y: Math.floor(i / columns) * (size + gap),
    width: size,
    height: size,
  }));
}

describe("gridCrossPoints", () => {
  it("3 列 × 2 行なら、間の交点 2 つに打つ (外周には打たない)", () => {
    expect(gridCrossPoints(layout(6, 3))).toEqual([
      { x: 101, y: 101 },
      { x: 203, y: 101 },
    ]);
  });

  it("最後の行が欠けた所は、作品がある境目にだけ打つ", () => {
    // 3 + 2: 下の行の 2 枚が挟む 1 つ目の境目だけ
    expect(gridCrossPoints(layout(5, 3))).toEqual([{ x: 101, y: 101 }]);
    // 3 + 1: 下の行に境目が無い
    expect(gridCrossPoints(layout(4, 3))).toEqual([]);
  });

  it("4 列 × 3 行なら 3 × 2 = 6 点", () => {
    expect(gridCrossPoints(layout(12, 4))).toHaveLength(6);
  });

  it("1 行だけ・1 列だけ・空なら打たない", () => {
    expect(gridCrossPoints(layout(5, 5))).toEqual([]);
    expect(gridCrossPoints(layout(4, 1))).toEqual([]);
    expect(gridCrossPoints([])).toEqual([]);
  });

  it("端数の幅や僅かなずれで行や境目が割れない", () => {
    const size = 55.05;
    const rects = layout(4, 2, size, 2).map((r, i) => ({
      ...r,
      // 測った値の丸めの違いを模す
      y: r.y + (i === 1 ? 0.4 : 0),
      x: r.x + (i === 3 ? -0.3 : 0),
    }));
    const points = gridCrossPoints(rects);
    expect(points).toHaveLength(1);
    expect(points[0]!.x).toBeCloseTo(size + 1, 0);
    expect(points[0]!.y).toBeCloseTo(size + 1, 0);
  });

  it("DOM の順に関わらず、位置から測る", () => {
    const rects = layout(6, 3).reverse();
    expect(gridCrossPoints(rects)).toEqual([
      { x: 101, y: 101 },
      { x: 203, y: 101 },
    ]);
  });
});

describe("crossPolygon / crossesPath", () => {
  it("十字は中心対称の 12 頂点で、全長と太さどおりの箱に収まる", () => {
    const center = { x: 10, y: 20 };
    const points = crossPolygon(center, 15, 3.5);
    expect(points).toHaveLength(12);
    for (const p of points) {
      expect(
        points.some(
          (q) =>
            Math.abs(q.x - (2 * center.x - p.x)) < 1e-9 &&
            Math.abs(q.y - (2 * center.y - p.y)) < 1e-9
        )
      ).toBe(true);
    }
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBe(15);
    expect(Math.max(...ys) - Math.min(...ys)).toBe(15);
    // 腕の太さ: 上の腕の幅
    expect(points[1]!.x - points[0]!.x).toBe(3.5);
  });

  it("点ごとに閉じた形を 1 本のパスにまとめる", () => {
    const d = crossesPath(
      [
        { x: 0, y: 0 },
        { x: 50, y: 50 },
      ],
      13,
      1.5
    );
    expect(d.match(/M/g)).toHaveLength(2);
    expect(d.match(/Z/g)).toHaveLength(2);
    expect(d.startsWith("M-0.75 -6.5L0.75 -6.5")).toBe(true);
    expect(crossesPath([], 13, 1.5)).toBe("");
  });
});
