import { describe, expect, it } from "vitest";
import { project, type Optics } from "../src/lib/stages/calibrate";
import {
  nextPanel,
  roughProjector,
  type Panel,
} from "../src/lib/stages/display-row";
import { parseStage, type StageScene } from "../src/lib/stages/model";
import {
  cornersOf,
  fitVenue,
  standing,
  type Piece,
  type Spot,
} from "../src/lib/stages/venue-fit";
import {
  aimedAt,
  displayThings,
  marksFor,
  placedIn,
  readVenue,
  solidsWith,
  solvedProjector,
  venueShaped,
  type Marks,
  type Thing,
} from "../src/lib/stages/venue-things";
import { opticsOf } from "../src/lib/stages/venue-view";

const size = { width: 1920, height: 1080 };
const real: Optics = {
  pos: [-0.4, 2.7, 5.4],
  rot: [-0.4, -0.12, 0.02],
  throwRatio: 1.25,
  shiftV: 0.05,
  ...size,
};
const box: Piece = {
  kind: "box",
  width: 1.2,
  depth: 0.9,
  height: 1.2,
  base: 0,
};
const boxSpot: Spot = { x: 1.6, z: 1.2, yaw: 0.4 };
const lit = (piece: Piece, spot: Spot, list: number[]) =>
  cornersOf(piece).map((corner, i) =>
    list.includes(i) ? project(real, standing(spot, corner)) : null
  );
const boxAt = (spot: Spot | null): Thing => ({
  code: "箱1",
  name: "箱",
  piece: box,
  spot,
});
const solve = (panels: Panel[], things: Thing[], marks: Marks) => {
  const all = [...displayThings(panels), ...things];
  const projectors = [roughProjector("PJ1")];
  const result = fitVenue(
    all.map((t) => t.piece),
    projectors.map((p) => ({
      ...size,
      throwRatio: p.throwRatio,
      shiftV: 0,
      known: false,
    })),
    marksFor(marks, projectors, all)
  );
  if (!result.ok) throw new Error(result.reason);
  return placedIn(result.fit, all);
};

describe("会場の物とステージの行き来 (#1449)", () => {
  it("ディスプレイの角にも光を合わせると、並べた場所を動かさずに、箱とプロジェクタの位置がそろう", () => {
    const panels = [nextPanel([], "DP1")];
    const [display] = displayThings(panels);
    const { lamps, spots } = solve(
      panels,
      [boxAt(null)],
      new Map([
        [
          "PJ1",
          new Map([
            ["DP1", lit(display!.piece, display!.spot!, [0, 1, 2, 3])],
            ["箱1", lit(box, boxSpot, [0, 1, 4, 5])],
          ]),
        ],
      ])
    );
    expect(spots[0]!.x).toBeCloseTo(0, 6);
    expect(spots[0]!.yaw).toBeCloseTo(0, 6);
    expect(spots[1]!.x).toBeCloseTo(boxSpot.x, 2);
    expect(spots[1]!.z).toBeCloseTo(boxSpot.z, 2);
    expect(spots[1]!.yaw).toBeCloseTo(boxSpot.yaw, 2);
    lamps[0]!.pos.forEach((n, i) => expect(n).toBeCloseTo(real.pos[i]!, 1));
  });

  it("解き直しても、前に決まった物は同じ場所に残る", () => {
    const marks: Marks = new Map([
      ["PJ1", new Map([["箱1", lit(box, boxSpot, [0, 1, 2, 3, 4, 5, 6])]])],
    ]);
    const { lamps, spots } = solve([], [boxAt(boxSpot)], marks);
    expect(spots[0]).toEqual({
      x: expect.closeTo(boxSpot.x, 9),
      z: expect.closeTo(boxSpot.z, 9),
      yaw: expect.closeTo(boxSpot.yaw, 9),
    });
    lamps[0]!.pos.forEach((n, i) => expect(n).toBeCloseTo(real.pos[i]!, 2));
    lamps[0]!.rot.forEach((n, i) => expect(n).toBeCloseTo(real.rot[i]!, 3));
  });

  it("ディスプレイを照らしていなければ、重ならない所へまとめて置く", () => {
    const panels = [nextPanel([], "DP1")];
    const { lamps, spots } = solve(
      panels,
      [boxAt(null)],
      new Map([
        ["PJ1", new Map([["箱1", lit(box, boxSpot, [0, 1, 2, 3, 4, 5, 6])]])],
      ])
    );
    expect(spots[0]).toBeNull();
    expect(spots[1]!.x - 0.6).toBeGreaterThan(panels[0]!.width / 2);
    // 箱から見たプロジェクタの位置は変わらない。
    const far = (o: Optics, s: Spot) =>
      Math.hypot(o.pos[0] - s.x, o.pos[2] - s.z);
    expect(far(lamps[0]!, spots[1]!)).toBeCloseTo(far(real, boxSpot), 2);
  });

  it("保存して読み戻しても、物の大きさ・場所と、角に映る画素が変わらない", () => {
    const panels = [nextPanel([], "DP1")];
    const wall: Thing = {
      code: "壁1",
      name: "壁",
      piece: { kind: "wall", width: 3, height: 2, base: 0.3 },
      spot: { x: 0.2, z: -1, yaw: -0.2 },
    };
    const things = [wall, boxAt(boxSpot)];
    const projector = solvedProjector(roughProjector("PJ1"), real);
    const { scene } = parseStage({
      name: "会場",
      visibility: "unlisted",
      scene: JSON.parse(
        JSON.stringify({
          solids: solidsWith(panels, things),
          projectors: [projector],
          rooms: [],
          seat: [0, 0, 3],
        } satisfies StageScene)
      ),
    });
    expect(venueShaped(scene)).toBe(true);
    const back = readVenue(scene);
    expect(back.panels).toHaveLength(1);
    back.things.forEach((t, i) => {
      expect(t.piece).toEqual({
        ...things[i]!.piece,
        base: expect.closeTo(things[i]!.piece.base, 9),
      });
      expect(t.spot!.yaw).toBeCloseTo(things[i]!.spot!.yaw, 9);
    });
    const px = aimedAt(scene.projectors[0]!, back.things[1]!);
    lit(box, boxSpot, [0, 1, 4, 5]).forEach((want, i) => {
      if (!want) return;
      const inside =
        want[0] >= 0 && want[0] <= 1920 && want[1] >= 0 && want[1] <= 1080;
      expect(!!px[i]).toBe(inside);
      if (!inside) return;
      expect(px[i]![0]).toBeCloseTo(want[0], 4);
      expect(px[i]![1]).toBeCloseTo(want[1], 4);
    });
    // 向きを消した前の形でも、ほぼ同じ方を向く。
    const old = { ...scene.projectors[0]! };
    delete old.rot;
    opticsOf(old).rot.forEach((n, i) =>
      expect(n).toBeCloseTo(i === 2 ? 0 : real.rot[i]!, 6)
    );
  });

  it("まだ光を合わせていない物は、重ならない仮の場所に置き、読み戻しても仮のまま", () => {
    const things = [boxAt(null), { ...boxAt(null), code: "箱2" }];
    const solids = solidsWith([nextPanel([], "DP1")], things);
    for (let i = 1; i < solids.length; i++)
      expect(solids[i]!.pos[0] - solids[i]!.params.w! / 2).toBeGreaterThan(
        solids[i - 1]!.pos[0] + solids[i - 1]!.params.w! / 2
      );
    const { things: back } = readVenue({
      solids,
      projectors: [roughProjector("PJ1")],
      seat: [0, 0, 3],
    });
    expect(back.map((t) => t.spot)).toEqual([null, null]);
  });
});
