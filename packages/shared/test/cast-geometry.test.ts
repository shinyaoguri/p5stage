import { describe, expect, it } from "vitest";

import {
  MAX_PERSPECTIVE_RATIO,
  constrainQuadCorner,
  fitRect,
  invertHomography,
  isConvexQuad,
  quadHomography,
  transformPoint,
  type Point,
  type Quad,
} from "../src/cast-geometry";

const square: Quad = {
  topLeft: { x: 0, y: 0 },
  topRight: { x: 100, y: 0 },
  bottomRight: { x: 100, y: 100 },
  bottomLeft: { x: 0, y: 100 },
};

/** 台形補正でよく作る形 (上辺が短い)。 */
const keystone: Quad = {
  topLeft: { x: 220, y: 40 },
  topRight: { x: 1700, y: 90 },
  bottomRight: { x: 1880, y: 1040 },
  bottomLeft: { x: 30, y: 1000 },
};

function perspectiveRatio(quad: Quad): number {
  const v = [quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft];
  const turns = v.map((p, i) => {
    const prev = v[(i + 3) % 4] as Point;
    const next = v[(i + 1) % 4] as Point;
    return Math.abs(
      (p.x - prev.x) * (next.y - p.y) - (p.y - prev.y) * (next.x - p.x)
    );
  });
  return Math.max(...turns) / Math.min(...turns);
}

function expectPoint(actual: Point | null, expected: Point) {
  expect(actual).not.toBeNull();
  expect(actual?.x).toBeCloseTo(expected.x, 6);
  expect(actual?.y).toBeCloseTo(expected.y, 6);
}

describe("isConvexQuad", () => {
  it("正方形と台形を凸と見る", () => {
    expect(isConvexQuad(square)).toBe(true);
    expect(isConvexQuad(keystone)).toBe(true);
  });

  it("左右に裏返した (反時計回りの) 四隅も凸と見る", () => {
    expect(
      isConvexQuad({
        topLeft: square.topRight,
        topRight: square.topLeft,
        bottomRight: square.bottomLeft,
        bottomLeft: square.bottomRight,
      })
    ).toBe(true);
  });

  it("凹んだ四隅・蝶ネクタイの形・潰れた四隅・有限でない座標を弾く", () => {
    expect(isConvexQuad({ ...square, bottomRight: { x: 30, y: 30 } })).toBe(
      false
    );
    expect(
      isConvexQuad({
        ...square,
        bottomRight: square.bottomLeft,
        bottomLeft: square.bottomRight,
      })
    ).toBe(false);
    expect(isConvexQuad({ ...square, bottomRight: { x: 50, y: 50 } })).toBe(
      false
    );
    expect(isConvexQuad({ ...square, topLeft: { x: NaN, y: 0 } })).toBe(false);
  });
});

describe("quadHomography", () => {
  it("単位矩形の 4 隅を四隅へ写す", () => {
    const h = quadHomography(keystone);
    expect(h).not.toBeNull();
    if (h === null) return;
    expectPoint(transformPoint(h, { x: 0, y: 0 }), keystone.topLeft);
    expectPoint(transformPoint(h, { x: 1, y: 0 }), keystone.topRight);
    expectPoint(transformPoint(h, { x: 1, y: 1 }), keystone.bottomRight);
    expectPoint(transformPoint(h, { x: 0, y: 1 }), keystone.bottomLeft);
  });

  it("逆変換で元の点に戻る", () => {
    const h = quadHomography(keystone);
    const inv = h === null ? null : invertHomography(h);
    expect(inv).not.toBeNull();
    if (h === null || inv === null) return;
    const uv = { x: 0.3, y: 0.7 };
    const there = transformPoint(h, uv);
    expect(there).not.toBeNull();
    if (there === null) return;
    expectPoint(transformPoint(inv, there), uv);
  });

  it("凸でない・有限でない四隅には変換を作らない", () => {
    expect(quadHomography({ ...square, bottomRight: { x: 30, y: 30 } })).toBe(
      null
    );
    expect(quadHomography({ ...square, topRight: { x: Infinity, y: 0 } })).toBe(
      null
    );
  });
});

describe("invertHomography", () => {
  it("特異な行列は null", () => {
    expect(invertHomography([1, 2, 3, 2, 4, 6, 0, 0, 1])).toBeNull();
  });
});

describe("constrainQuadCorner", () => {
  it("凸のまま動かせる先なら、そのまま返す", () => {
    expect(
      constrainQuadCorner(square, "bottomRight", { x: 120, y: 90 })
    ).toEqual({ x: 120, y: 90 });
  });

  it("凹ませる先へ引くと、凸の内側で止まる", () => {
    const moved = constrainQuadCorner(square, "bottomRight", { x: 20, y: 20 });
    expect(isConvexQuad({ ...square, bottomRight: moved })).toBe(true);
    // 引いた先からは離れるが、元の位置よりは引いた方へ寄る
    expect(moved).not.toEqual({ x: 20, y: 20 });
    expect(moved.x).toBeLessThan(100);
  });

  it("遠近の強さを上限までに抑える", () => {
    const moved = constrainQuadCorner(square, "topRight", { x: 0.5, y: 50 });
    const next = { ...square, topRight: moved };
    expect(isConvexQuad(next)).toBe(true);
    // 遠近の強さ = 4 頂点の曲がりの絶対値の最大 / 最小
    expect(perspectiveRatio(next)).toBeLessThanOrEqual(
      MAX_PERSPECTIVE_RATIO + 1e-6
    );
    // 上限の手前までは寄る (引っかかって止まらない)
    expect(perspectiveRatio(next)).toBeGreaterThan(MAX_PERSPECTIVE_RATIO / 2);
  });

  it("元の四隅が凸でなければ制限しない (直せなくならないように)", () => {
    const concave = { ...square, bottomRight: { x: 30, y: 30 } };
    expect(
      constrainQuadCorner(concave, "bottomRight", { x: 10, y: 10 })
    ).toEqual({ x: 10, y: 10 });
  });
});

describe("fitRect", () => {
  const frame = { width: 1920, height: 1080 };

  it("収める: 縦長の作品は左右に帯を残して中央に置く", () => {
    expect(fitRect({ width: 400, height: 800 }, frame, "contain")).toEqual({
      x: 690,
      y: 0,
      width: 540,
      height: 1080,
    });
  });

  it("収める: 横長の作品は上下に帯を残す", () => {
    expect(fitRect({ width: 1000, height: 250 }, frame, "contain")).toEqual({
      x: 0,
      y: 300,
      width: 1920,
      height: 480,
    });
  });

  it("埋める: 縦長の作品は上下がはみ出す", () => {
    expect(fitRect({ width: 400, height: 800 }, frame, "cover")).toEqual({
      x: 0,
      y: -1380,
      width: 1920,
      height: 3840,
    });
  });

  it("引き伸ばす: 仮想キャンバス全体", () => {
    expect(fitRect({ width: 400, height: 800 }, frame, "stretch")).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
  });

  it("同じ縦横比なら、どの合わせ方でも全体に重なる", () => {
    for (const mode of ["contain", "cover", "stretch"] as const) {
      expect(fitRect({ width: 960, height: 540 }, frame, mode)).toEqual({
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
      });
    }
  });

  it("作品の大きさが分からない (0 や NaN) なら全体を返す", () => {
    expect(fitRect({ width: 0, height: 100 }, frame, "contain")).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    expect(fitRect({ width: NaN, height: 100 }, frame, "cover")).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
  });
});
