import { describe, expect, it } from "vitest";
import { project, type Optics } from "../src/lib/stages/calibrate";
import {
  nextPanel,
  roughProjector,
  type Panel,
} from "../src/lib/stages/display-row";
import { placed } from "../src/lib/stages/align";
import {
  parseStage,
  type StageScene,
  type Vec3,
} from "../src/lib/stages/model";
import {
  cornersOf,
  facing,
  fitVenue,
  standing,
  type Piece,
  type Spot,
} from "../src/lib/stages/venue-fit";
import {
  aimedAt,
  displayThings,
  facesIn,
  litOutline,
  marksFor,
  outlineOf,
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

const standingAt = (home: Spot, at: Vec3): Spot => {
  const [x, , z] = standing(home, at);
  return { x, z, yaw: home.yaw };
};

describe("会場の物とステージの行き来 (#1449)", () => {
  it("ディスプレイの角にも光を合わせると、並べた場所を動かさずに、箱とプロジェクタの位置がそろう", () => {
    const panels = [nextPanel([])];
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
    const panels = [nextPanel([])];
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
    const panels = [nextPanel([])];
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
    const solids = solidsWith([nextPanel([])], things);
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

  it("直角の 2 面は、左・右・乗っている面の 3 枚になり、読み戻すと 1 つに戻る (#1480)", () => {
    const corner: Thing = {
      code: "CN1",
      name: "直角の面 1",
      piece: {
        kind: "corner",
        width: 0.8,
        depth: 0.6,
        height: 0.45,
        base: 0.7,
        open: 0.03,
      },
      spot: { x: 0.2, z: -0.1, yaw: -0.6 },
    };
    const on: Thing = {
      code: "BX1",
      name: "箱",
      piece: { kind: "box", width: 0.2, depth: 0.2, height: 0.2, base: 0.7 },
      spot: standingAt(corner.spot!, [0.9, 0, 0.3]),
    };
    const solids = solidsWith([], [corner, on]);
    expect(solids.map((s) => s.code)).toEqual(["CN1L", "CN1R", "CN1T", "BX1"]);
    const at = (code: string, x: number, y: number) => {
      const s = solids.find((o) => o.code === code)!;
      return placed(
        { pos: s.pos, rot: s.rot!.map((n) => (n * Math.PI) / 180) as Vec3 },
        [(x * s.params.w!) / 2, (y * s.params.h!) / 2, 0]
      );
    };
    const near = (a: Vec3, b: Vec3) =>
      a.forEach((n, i) => expect(n).toBeCloseTo(b[i]!, 9));
    const corners = cornersOf(corner.piece).map((c) =>
      standing(corner.spot!, c)
    );
    // 左右の面の上の角が、合わせ目でつながる。
    near(at("CN1L", -1, 1), corners[0]!);
    near(at("CN1L", 1, 1), corners[1]!);
    near(at("CN1R", -1, 1), corners[1]!);
    near(at("CN1R", 1, -1), corners[3]!);
    // 乗っている面は、合わせ目の下から始まり、上を向き、箱の下まで届く。
    near(at("CN1T", -1, 1), corners[4]!);
    const top = solids[2]!;
    expect(top.params.w).toBeCloseTo(1, 9);
    expect(top.params.h).toBeCloseTo(0.6, 9);

    const scene: StageScene = {
      solids,
      projectors: [solvedProjector(roughProjector("PJ1"), real)],
      rooms: [],
      seat: [0, 0, 3],
    };
    expect(venueShaped(scene)).toBe(true);
    const [back] = readVenue(scene).things;
    expect(readVenue(scene).things).toHaveLength(2);
    near(
      cornersOf(back!.piece).map((c) => standing(back!.spot!, c))[5]!,
      corners[5]!
    );
    expect(back).toMatchObject({ code: "CN1", name: "直角の面 1" });
    // エディタで片方だけを動かしたら、この画面では開かない。
    const [left, ...rest] = solids;
    const apart = { ...left!, pos: [9, 1, 0] as Vec3 };
    expect(venueShaped({ ...scene, solids: [apart, ...rest] })).toBe(false);
    expect(venueShaped({ ...scene, solids: rest })).toBe(false);
  });

  it("壁と床は 2 枚の面になり、読み戻すと 1 つに戻る (#1492)", () => {
    const floor: Thing = {
      code: "WF1",
      name: "壁と床 1",
      piece: { kind: "floor", width: 2.4, height: 1.5, depth: 1.6, base: 0 },
      spot: { x: 0.4, z: -0.2, yaw: 0.5 },
    };
    const solids = solidsWith([], [floor]);
    expect(solids.map((s) => s.code)).toEqual(["WF1W", "WF1F"]);
    const corners = cornersOf(floor.piece).map((c) => standing(floor.spot!, c));
    // どちらの面も、左上・右上・右下・左下の順に、合わせた点と同じ所にある。
    const wanted = [
      [0, 1, 2, 3],
      [3, 2, 4, 5],
    ];
    solids.forEach((s, side) =>
      [
        [-1, 1],
        [1, 1],
        [1, -1],
        [-1, -1],
      ].forEach(([x, y], i) =>
        placed(
          { pos: s.pos, rot: s.rot!.map((n) => (n * Math.PI) / 180) as Vec3 },
          [(x! * s.params.w!) / 2, (y! * s.params.h!) / 2, 0]
        ).forEach((n, k) =>
          expect(n).toBeCloseTo(corners[wanted[side]![i]!]![k]!, 9)
        )
      )
    );

    const scene: StageScene = {
      solids,
      projectors: [solvedProjector(roughProjector("PJ1"), real)],
      rooms: [],
      seat: [0, 0, 3],
    };
    expect(venueShaped(scene)).toBe(true);
    const { things } = readVenue(scene);
    expect(things).toHaveLength(1);
    expect(things[0]).toMatchObject({
      code: "WF1",
      name: "壁と床 1",
      piece: { kind: "floor", width: 2.4, depth: 1.6 },
    });
    // エディタで片方だけ動かしたら、この画面では直せない。
    const [wall, ground] = solids;
    const apart = { ...ground!, pos: [1, 0, 1] as Vec3 };
    expect(venueShaped({ ...scene, solids: [wall!, apart] })).toBe(false);
  });
});

describe("会場に映す輪郭 (#1517)", () => {
  const eye: Vec3 = [-0.4, 2.7, 5.4];
  const wall: Thing = {
    code: "WL1",
    name: "壁",
    piece: { kind: "wall", width: 3, height: 2, base: 0 },
    spot: { x: 0, z: 0, yaw: 0 },
  };
  const floor: Thing = {
    code: "WF1",
    name: "壁と床",
    piece: { kind: "floor", width: 3, depth: 2, height: 2, base: 0 },
    spot: { x: 0, z: 0, yaw: 0 },
  };
  const crate: Thing = {
    code: "BX1",
    name: "箱",
    piece: { kind: "box", width: 0.8, depth: 0.6, height: 0.7, base: 0 },
    spot: { x: 0.3, z: 0.9, yaw: 0.3 },
  };
  const length = (lines: [Vec3, Vec3][]) =>
    lines.reduce(
      (sum, [a, b]) => sum + Math.hypot(...a.map((n, i) => n - b[i]!)),
      0
    );
  /** 箱の中を通らずに、レンズから見えるか。 */
  const clear = ([x, y, z]: Vec3) => {
    const { yaw, x: cx, z: cz } = crate.spot!;
    for (let k = 1; k < 400; k++) {
      const s = k / 400;
      const p = [
        eye[0] + (x - eye[0]) * s - cx,
        eye[1] + (y - eye[1]) * s,
        eye[2] + (z - eye[2]) * s - cz,
      ] as const;
      const a = p[0] * Math.cos(yaw) - p[2] * Math.sin(yaw);
      const c = p[0] * Math.sin(yaw) + p[2] * Math.cos(yaw);
      if (
        Math.abs(a) < 0.4 - 0.02 &&
        Math.abs(c) < 0.3 - 0.02 &&
        p[1] > 0.02 &&
        p[1] < 0.7 - 0.02
      )
        return false;
    }
    return true;
  };

  it("箱だけなら、手前の 3 面を囲む 9 本を残し、奥の 3 本を除く", () => {
    const lines = litOutline(eye, crate, [crate]);
    expect(lines).toHaveLength(9);
    // 奥の下の隅に集まる 3 本が無い。
    const far = standing(crate.spot!, cornersOf(crate.piece)[6]!);
    for (const line of lines)
      for (const p of line)
        expect(Math.hypot(...p.map((n, i) => n - far[i]!))).toBeGreaterThan(
          0.1
        );
  });
  it.each([
    ["壁", wall],
    ["壁と床", floor],
  ])("%s の辺のうち、箱の裏に隠れる所だけを除く", (_, back) => {
    const whole = length(litOutline(eye, back, [back]));
    const lines = litOutline(eye, back, [back, crate]);
    expect(length(lines)).toBeLessThan(whole - 0.2);
    for (const [a, b] of lines)
      for (let k = 0; k <= 20; k++)
        expect(clear(a.map((n, i) => n + ((b[i]! - n) * k) / 20) as Vec3)).toBe(
          true
        );
  });
  it("壁に付けて床に置いた箱の、見える辺は、数 mm めり込んでも残る", () => {
    const near: Thing = {
      ...crate,
      piece: { ...crate.piece, base: -0.005 },
      spot: { x: 0.3, z: 0.295, yaw: 0 },
    };
    expect(litOutline(eye, near, [floor, near])).toHaveLength(9);
  });
  it("物の面は、どれも辺で囲まれている", () => {
    for (const thing of [wall, floor, crate]) {
      const [key, lines] = [
        (p: Vec3) => p.map((n) => n.toFixed(4)).join(),
        outlineOf(thing),
      ];
      const known = new Set(
        lines.flatMap(([a, b]) => [
          `${key(a)}|${key(b)}`,
          `${key(b)}|${key(a)}`,
        ])
      );
      for (const face of facesIn(thing, [thing]))
        for (const [i, p] of face.entries())
          expect(known).toContain(
            `${key(p)}|${key(face[(i + 1) % face.length]!)}`
          );
    }
  });
  it("直角の 2 面を手前から照らすと、7 本とも残る", () => {
    const piece: Piece = {
      kind: "corner",
      width: 1,
      depth: 1,
      height: 1,
      base: 0,
    };
    const corner: Thing = {
      code: "AN1",
      name: "直角の 2 面",
      piece,
      spot: { x: 0, z: 0, yaw: facing(piece) },
    };
    expect(litOutline([0, 1.5, 5], corner, [corner])).toHaveLength(7);
  });
});
