/** 一覧の札に塗る、映る所のます (#1630)。期待値は、置いた機器と投射比から手で出す。 */
import { describe, expect, it } from "vitest";

import { litTiles, type LitTile } from "../src/components/stages/lit-tiles";
import { buildVenue } from "../src/components/stages/venue-mesh";
import type { StageScene, Vec3 } from "../src/lib/stages/model";

/** 幅 8 m・高さ 4 m の壁に、正面 4 m から幅 4 m・高さ 2.25 m で映す。 */
const tiles = (at: number[], over: Partial<StageScene> = {}) =>
  litTiles(
    buildVenue(
      {
        seat: [0, 0, 5],
        solids: [
          {
            code: "W",
            name: "壁",
            kind: "plane",
            params: { w: 8, h: 4 },
            pos: [0, 2, 0],
          },
        ],
        projectors: at.map((x) => ({
          pos: [x, 2, 4] as Vec3,
          target: [x, 2, 0] as Vec3,
          width: 1920,
          height: 1080,
          throwRatio: 1,
          mount: "正面",
        })),
        ...over,
      },
      new Map()
    )
  );
const range = (list: LitTile[], axis: "x" | "y") => {
  const all = list.flatMap(({ points }) => points.map((p) => p[axis]));
  return [Math.min(...all), Math.max(...all)] as const;
};

describe("litTiles", () => {
  it("光の届く範囲だけを塗る", () => {
    const wall = tiles([0]).get("W")!;
    const [left, right] = range(wall, "x");
    const [low, high] = range(wall, "y");
    expect(left).toBeCloseTo(-2, 0);
    expect(right).toBeCloseTo(2, 0);
    expect(low).toBeCloseTo(0.9, 0);
    expect(high).toBeCloseTo(3.1, 0);
    expect(new Set(wall.map(({ output }) => output))).toEqual(new Set([0]));
    expect(new Set(wall.map(({ bright }) => bright)).size).toBe(2);
  });

  it("重なる所は、届いている出力の色が半々に入れ替わる", () => {
    const wall = tiles([0, 0]).get("W")!;
    const second = wall.filter(({ output }) => output === 1).length;
    expect(second / wall.length).toBeCloseTo(0.5, 1);
  });

  it("映す物が無ければ、何も塗らない", () => {
    expect(tiles([]).size).toBe(0);
  });
});
