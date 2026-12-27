import { describe, expect, it } from "vitest";

import { MAX_ZOOM, settled, WHOLE, zoomed } from "../src/scripts/cast/zoom";

const whole = { width: 400, height: 300 };

describe("絵の拡大 (#1455)", () => {
  it("ポインタの下にあるものは、拡大しても動かない", () => {
    const at = { x: 80, y: -40 };
    const first = zoomed(WHOLE, 2, at, whole);
    expect(first).toEqual({ scale: 2, x: -80, y: 40 });
    const second = zoomed(first, 2, at, whole);
    // 等倍のときの位置に戻すと、どちらも同じ点を指す。
    expect((at.x - second.x) / second.scale).toBeCloseTo(80);
    expect((at.y - second.y) / second.scale).toBeCloseTo(-40);
  });

  it("上限を超えず、全体が見える倍率まで戻すと真ん中に戻る", () => {
    const near = zoomed(WHOLE, 100, { x: 100, y: 0 }, whole);
    expect(near.scale).toBe(MAX_ZOOM);
    expect(zoomed(near, 0.001, { x: 0, y: 0 }, whole)).toEqual(WHOLE);
  });

  it("絵を見失う所までは動かせない", () => {
    expect(settled({ scale: 2, x: 9999, y: -9999 }, whole)).toEqual({
      scale: 2,
      x: 400,
      y: -300,
    });
  });
});
