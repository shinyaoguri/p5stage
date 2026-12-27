import { describe, expect, it } from "vitest";

import { edgeRamps, rectQuad, type Quad } from "../src";

const at = ([a, b, c]: readonly number[], x: number, y: number) =>
  a! * x + b! * y + c!;

describe("四隅の辺からの近さ (#1458)", () => {
  const widths = { top: 10, right: 20, bottom: 0, left: 5 };

  it("辺の上で 0、内側へ幅のぶん入った所で 1 になる", () => {
    const quad = rectQuad({ x: 100, y: 50, width: 200, height: 100 });
    const [top, right, bottom, left] = edgeRamps(quad, widths);
    expect(at(top!, 200, 50)).toBeCloseTo(0);
    expect(at(top!, 130, 60)).toBeCloseTo(1);
    expect(at(right!, 300, 90)).toBeCloseTo(0);
    expect(at(right!, 280, 90)).toBeCloseTo(1);
    expect(at(left!, 105, 90)).toBeCloseTo(1);
    // 幅の無い辺は、どこでも 1。
    expect(bottom).toEqual([0, 0, 1]);
  });

  it("裏返した四隅でも、内側へ向かって増える", () => {
    const { topLeft, topRight, bottomRight, bottomLeft } = rectQuad({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    const mirrored: Quad = {
      topLeft: topRight,
      topRight: topLeft,
      bottomRight: bottomLeft,
      bottomLeft: bottomRight,
    };
    for (const ramp of edgeRamps(mirrored, widths))
      expect(at(ramp, 50, 50)).toBeGreaterThan(0);
  });
});
