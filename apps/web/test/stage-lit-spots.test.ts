/** 出力の番号を、面のどこに出すか (#1629)。期待値は、置いた機器と投射比から手で出す。 */
import { describe, expect, it } from "vitest";

import { lensCameras, litSpots } from "../src/components/stages/lit-spots";
import { buildVenue } from "../src/components/stages/venue-mesh";
import type { SolidDef, StageScene, Vec3 } from "../src/lib/stages/model";

const wall = (over: Partial<SolidDef> = {}): SolidDef => ({
  code: "W",
  name: "壁",
  kind: "plane",
  params: { w: 8, h: 4 },
  pos: [0, 2, 0],
  ...over,
});
/** 壁の正面 4 m から、幅 4 m・高さ 2.25 m に映す台。 */
const lamp = (x: number, y = 2) => ({
  pos: [x, y, 4] as Vec3,
  target: [x, y, 0] as Vec3,
  width: 1920,
  height: 1080,
  throwRatio: 1,
  mount: "正面",
});
const spots = (
  solids: SolidDef[],
  projectors: StageScene["projectors"],
  least = 0.05
) => {
  const venue = buildVenue({ seat: [0, 0, 5], solids, projectors }, new Map());
  return litSpots(venue, lensCameras(venue), least);
};

describe("litSpots", () => {
  it("並べた 2 台の番号を、それぞれの光の真ん中に出す", () => {
    const found = spots([wall()], [lamp(-2), lamp(2)]);
    expect(found.map(({ surface, output }) => [surface, output])).toEqual([
      ["W", 0],
      ["W", 1],
    ]);
    for (const [i, x] of [-2, 2].entries()) {
      expect(found[i]!.at[0]).toBeCloseTo(x, 0);
      expect(found[i]!.at[1]).toBeCloseTo(2, 0);
      expect(found[i]!.at[2]).toBeCloseTo(0, 6);
    }
  });

  it("同じ所に重ねた 2 台の番号は、番号の順に右へ並べて重ねない", () => {
    const [a, b] = spots([wall()], [lamp(0), lamp(0)]);
    expect([a!.output, b!.output]).toEqual([0, 1]);
    expect(b!.at[0] - a!.at[0]).toBeGreaterThanOrEqual(a!.size);
  });

  it("裏を向いた面と、ほかの物の影になる面には出さない", () => {
    const back = wall({ code: "B", rot: [0, 180, 0] });
    const hidden = wall({ code: "H", pos: [0, 2, -1] });
    const found = spots([wall(), back, hidden], [lamp(0)]);
    expect(found.map(({ surface }) => surface)).toEqual(["W"]);
  });

  it("真ん中に物が重なる面では、番号を物の陰に置かない", () => {
    // 壁のすぐ手前の板が、光の真ん中を隠す。
    const board = wall({
      code: "B",
      params: { w: 1.2, h: 1.2 },
      pos: [0, 2, 0.02],
    });
    const on = spots([wall(), board], [lamp(0)]).find(
      ({ surface }) => surface === "W"
    )!;
    const clear = Math.max(Math.abs(on.at[0]), Math.abs(on.at[1] - 2));
    expect(clear).toBeGreaterThanOrEqual(0.6 + on.size / 2 - 0.05);
  });

  it("ディスプレイには自分の番号だけを出し、プロジェクタの番号を出さない", () => {
    const screen = wall({
      code: "DP1",
      kind: "display",
      params: { w: 1.6, h: 0.9 },
      pos: [0, 2, 0.5],
      pixels: [1920, 1080],
    });
    const found = spots([wall(), screen], [lamp(0)]);
    expect(found.filter(({ surface }) => surface === "DP1")).toEqual([
      { surface: "DP1", output: 1, at: [0, 2, 0.5], size: 0.45 },
    ]);
  });

  it("平らな面に重ねて並べた絵の番号は、まとめた 1 面の中の、それぞれの絵に出す", () => {
    const picture = (code: string, x: number) =>
      wall({
        code,
        kind: "display",
        params: { w: 4, h: 2 },
        pos: [x, 2, 0],
        pixels: [1920, 960],
      });
    const found = spots([picture("PS1", -1.5), picture("PS2", 1.5)], []);
    expect(
      found.map(({ surface, output, at }) => [surface, output, at])
    ).toEqual([
      ["PS1", 0, [-1.5, 2, 0]],
      ["PS1", 1, [1.5, 2, 0]],
    ]);
  });

  it("読めないほど小さい番号は出さない", () => {
    const small = [wall({ params: { w: 0.1, h: 0.1 } })];
    expect(spots(small, [lamp(0)], 0.04)).toHaveLength(1);
    expect(spots(small, [lamp(0)], 0.06)).toEqual([]);
  });
});
