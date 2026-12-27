import { describe, expect, it } from "vitest";
import { project, type Optics } from "../src/lib/stages/calibrate";
import {
  cornersOf,
  fitVenue,
  standing,
  type Lamp,
  type Mark,
  type Piece,
  type Spot,
} from "../src/lib/stages/venue-fit";

const size = { width: 1920, height: 1080 };
const wall: Piece = { kind: "wall", width: 3.3, height: 1.4, base: 0 };
const box: Piece = {
  kind: "box",
  width: 1.2,
  depth: 0.9,
  height: 1.2,
  base: 0,
};
const lamp: Optics = {
  pos: [-0.4, 2.7, 5.4],
  rot: [-0.4, -0.12, 0.02],
  throwRatio: 1.25,
  shiftV: 0.05,
  ...size,
};
const unknown: Lamp = { ...size, throwRatio: 1.5, shiftV: 0, known: false };
const known: Lamp = { ...unknown, throwRatio: 1.25, known: true };
const home: Spot = { x: 0, z: 0, yaw: 0 };
const spot: Spot = { x: 0.9, z: 1.5, yaw: 0.4 };
const TOP = [0, 1, 4, 5];

function noise(seed: number) {
  let n = seed;
  const next = () => {
    n = (n * 48271) % 2147483647;
    return n / 2147483647;
  };
  return () =>
    Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}
const marksOf = (
  at: number,
  optics: Optics,
  piece: number,
  shape: Piece,
  place: Spot,
  list: number[]
): Mark[] =>
  list.map((corner) => ({
    lamp: at,
    piece,
    corner,
    px: project(optics, standing(place, cornersOf(shape)[corner]!))!,
  }));
const both = [
  ...marksOf(0, lamp, 0, wall, home, [0, 1, 2, 3]),
  ...marksOf(0, lamp, 1, box, spot, TOP),
];
const solved = (...args: Parameters<typeof fitVenue>) => {
  const result = fitVenue(...args);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.fit;
};
const off = (a: Spot | null | undefined, b: Spot) =>
  Math.hypot(a!.x - b.x, a!.z - b.z);
const reason = (...args: Parameters<typeof fitVenue>) => {
  const result = fitVenue(...args);
  return result.ok ? "ok" : result.reason;
};

describe("大きさと光から位置を求める (#1449)", () => {
  it("壁と箱の角から、箱の置き場所・向きとプロジェクタが求まる", () => {
    const fit = solved([wall, box], [unknown], both);
    expect(off(fit.spots[1], spot)).toBeLessThan(0.001);
    expect(fit.spots[1]!.yaw).toBeCloseTo(0.4, 3);
    fit.lamps[0]!.pos.forEach((n, i) => expect(n).toBeCloseTo(lamp.pos[i]!, 2));
    expect(fit.lamps[0]!.throwRatio).toBeCloseTo(1.25, 2);
    expect(Math.max(...fit.misses)).toBeLessThan(0.01);
    expect(fit.vague).toEqual([false]);
  });

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))(
    "合わせる誤差と測る誤差があっても、箱の位置は数 cm に収まる (%i 通り目)",
    (seed) => {
      const g = noise(seed);
      const rough = (p: Piece) => ({
        ...p,
        width: p.width + g() * 0.005,
        height: p.height + g() * 0.005,
        ...(p.kind === "box" && { depth: p.depth + g() * 0.005 }),
      });
      const fit = solved(
        [rough(wall), rough(box)],
        [unknown],
        both.map((m) => ({ ...m, px: [m.px[0] + g(), m.px[1] + g()] }))
      );
      expect(off(fit.spots[1], spot)).toBeLessThan(0.08);
    }
  );

  it("箱だけでも、見える 7 つの角で求まる", () => {
    const marks = marksOf(0, lamp, 0, box, home, [0, 1, 2, 3, 4, 5, 6]);
    const fit = solved([box], [unknown], marks);
    fit.lamps[0]!.pos.forEach((n, i) => expect(n).toBeCloseTo(lamp.pos[i]!, 2));
  });

  it("壁 1 枚を正面から照らすと、投射比は今の値のまま、壁に映る所だけが合う", () => {
    const front: Optics = { ...lamp, pos: [0, 0.7, 5], rot: [0, 0, 0] };
    const marks = marksOf(0, front, 0, wall, home, [0, 1, 2, 3]);
    const fit = solved([wall], [unknown], marks);
    expect(fit.vague).toEqual([true]);
    expect(fit.lamps[0]!.throwRatio).toBeCloseTo(1.5, 6);
    expect(Math.max(...fit.misses)).toBeLessThan(3);
    // 角を合わせていない壁の中ほどにも、同じ所が映る。
    const at: [number, number, number] = [0.7, 0.9, 0];
    const [a, b] = [front, fit.lamps[0]!].map((o) => project(o, at)!);
    expect(Math.hypot(a![0] - b![0], a![1] - b![1])).toBeLessThan(3);
    // 投射比が分かれば、距離も近くなる。
    const near = solved([wall], [known], marks);
    expect(near.lamps[0]!.pos[2]).toBeCloseTo(5, 1);
  });

  it("同じ箱を照らす 2 台目の位置も、一緒に求まる", () => {
    const second: Optics = {
      ...lamp,
      pos: [3.6, 2.6, 4.4],
      rot: [-0.45, 0.6, 0],
    };
    const fit = solved(
      [wall, box],
      [unknown, unknown],
      [...both, ...marksOf(1, second, 1, box, spot, [0, 1, 2, 3, 4, 5, 6])]
    );
    fit.lamps[1]!.pos.forEach((n, i) =>
      expect(n).toBeCloseTo(second.pos[i]!, 2)
    );
    expect(off(fit.spots[1], spot)).toBeLessThan(0.001);
  });

  it("つながる物の無いプロジェクタ、足りない角、入れ違えた大きさは、理由を返す", () => {
    const alone = marksOf(1, lamp, 1, box, home, [0, 1, 2, 3, 4, 5, 6]);
    const first = marksOf(0, lamp, 0, box, home, [0, 1, 2, 3, 4, 5, 6]);
    expect(
      fitVenue([box, box], [unknown, unknown], [...first, ...alone])
    ).toEqual({ ok: false, reason: "apart", lamp: 1 });
    expect(fitVenue([wall, box], [unknown], both.slice(0, 5))).toEqual({
      ok: false,
      reason: "few",
      need: 1,
    });
    const wrong: Piece = { ...box, width: 2.4 } as Piece;
    expect(reason([wall, wrong], [unknown], both)).toBe("mismatch");
  });

  describe("壁と床 (#1492)", () => {
    const floor: Piece = {
      kind: "floor",
      width: 2.4,
      height: 1.5,
      depth: 1.6,
      base: 0,
    };
    const crate: Piece = {
      kind: "box",
      width: 0.5,
      depth: 0.4,
      height: 0.6,
      base: 0,
    };
    const there: Spot = { x: 0.3, z: 0.8, yaw: 0.35 };
    // 天井から、壁と床の境を見下ろす。
    const lamp: Optics = {
      pos: [0.4, 2.8, 4.2],
      rot: [-0.5, 0.08, 0.01],
      throwRatio: 1.2,
      shiftV: 0.05,
      ...size,
    };

    it.each(Array.from({ length: 6 }, (_, i) => i + 1))(
      "壁と床の 6 点から、プロジェクタと、前に置いた測っていない箱が求まる (%i 通り目)",
      (seed) => {
        const g = noise(seed);
        const marks = [
          ...marksOf(
            0,
            lamp,
            0,
            floor,
            { x: 0, z: 0, yaw: 0 },
            [0, 1, 2, 3, 4, 5]
          ),
          ...marksOf(0, lamp, 1, crate, there, [0, 1, 2, 3, 4, 5, 6]),
        ].map((m) => ({
          ...m,
          px: [m.px[0] + 2 * g(), m.px[1] + 2 * g()] as [number, number],
        }));
        const fit = solved(
          [
            floor,
            {
              ...crate,
              width: 1,
              depth: 1,
              height: 1,
              free: ["width", "height", "depth"],
            },
          ],
          [unknown],
          marks
        );
        expect(fit.vague).toEqual([false]);
        fit.lamps[0]!.pos.forEach((n, i) =>
          expect(Math.abs(n - lamp.pos[i]!)).toBeLessThan(0.15)
        );
        expect(Math.abs(fit.pieces[1]!.width - 0.5)).toBeLessThan(0.03);
        expect(Math.abs(fit.pieces[1]!.height - 0.6)).toBeLessThan(0.03);
        expect(off(fit.spots[1], there)).toBeLessThan(0.06);
      }
    );
  });

  describe("直角の 2 面 (#1480)", () => {
    const desk: Optics = {
      pos: [0.35, 1.9, 2.3],
      rot: [-0.42, 0.14, 0.02],
      throwRatio: 1.35,
      shiftV: 0.1,
      ...size,
    };
    const corner: Piece = {
      kind: "corner",
      width: 0.7,
      depth: 0.6,
      height: 0.45,
      base: 0.7,
    };
    const bent = { ...corner, open: 0.035 };
    const at: Spot = { x: 0, z: 0, yaw: -Math.PI / 4 };
    const real: Piece = {
      kind: "box",
      width: 0.26,
      depth: 0.16,
      height: 0.18,
      base: 0.7,
    };
    const guess: Piece = {
      ...real,
      width: 1,
      depth: 1,
      height: 1,
      free: ["width", "height", "depth"],
    };
    const there: Spot = { x: 0.02, z: 0.5, yaw: 0.3 };
    const six = marksOf(0, desk, 0, bent, at, [0, 1, 2, 3, 4, 5]);
    const seven = marksOf(0, desk, 1, real, there, [0, 1, 2, 3, 4, 5, 6]);

    it("2 面の寸法と光だけから、プロジェクタ・開き・測っていない箱の大きさが求まる", () => {
      const fit = solved([corner, guess], [unknown], [...six, ...seven]);
      expect(fit.vague).toEqual([false]);
      expect(fit.lamps[0]!.throwRatio).toBeCloseTo(1.35, 1);
      fit.lamps[0]!.pos.forEach((n, i) =>
        expect(n).toBeCloseTo(desk.pos[i]!, 1)
      );
      expect((fit.pieces[0] as { open: number }).open).toBeCloseTo(0.035, 2);
      const { width, depth, height } = fit.pieces[1] as typeof guess & {
        depth: number;
      };
      expect(width).toBeCloseTo(0.26, 2);
      expect(depth).toBeCloseTo(0.16, 2);
      expect(height).toBeCloseTo(0.18, 2);
      expect(off(fit.spots[1], there)).toBeLessThan(0.01);
    });

    it.each(Array.from({ length: 8 }, (_, i) => i + 1))(
      "合わせる誤差があっても、箱の寸法は 2 cm に収まる (%i 通り目)",
      (seed) => {
        const g = noise(seed);
        const fit = solved(
          [corner, guess],
          [unknown],
          [...six, ...seven].map((m) => ({
            ...m,
            px: [m.px[0] + 2 * g(), m.px[1] + 2 * g()],
          }))
        );
        expect(Math.abs(fit.pieces[1]!.width - 0.26)).toBeLessThan(0.02);
        expect(Math.abs(fit.pieces[1]!.height - 0.18)).toBeLessThan(0.02);
        expect(off(fit.spots[1], there)).toBeLessThan(0.04);
      }
    );

    it("箱の角が 1 つの面だけなら、奥行きを当て推量せず、2 面だけを決める", () => {
      const fit = solved(
        [corner, guess],
        [unknown],
        [...six, ...seven.slice(0, 4)]
      );
      expect(fit.spots[0]).not.toBeNull();
      expect(fit.spots[1]).toBeNull();
      expect(fit.misses).toHaveLength(6);
    });

    it("測っていない箱だけでは決まらない", () => {
      expect(
        reason([guess], [unknown], [...seven.map((m) => ({ ...m, piece: 0 }))])
      ).toBe("few");
    });
  });

  // 初めの 6 通りは、直す前に「決まらない」になった。
  it.each([11, 19, 24, 28, 32, 39, 1, 2])(
    "2 台がそれぞれ角の一部しか照らさなくても、測っていない箱を手がかりに 1 通りに決まる (#1491, %i 通り目)",
    (seed) => {
      const g = noise(seed);
      const panels: Piece = {
        kind: "corner",
        width: 2.4,
        depth: 2.4,
        height: 2,
        base: 0,
      };
      const parcel: Piece = {
        kind: "box",
        width: 0.6,
        depth: 0.6,
        height: 0.8,
        base: 0,
      };
      const lit = (x: number, to: number): Optics => ({
        pos: [x, 2.7, 6.2],
        rot: [
          -Math.atan2(1.9, Math.hypot(to - x, 5.3)),
          Math.atan2(x - to, 5.3),
          0,
        ],
        throwRatio: 1.25,
        shiftV: 0,
        ...size,
      });
      const sides = [lit(-1.9, -0.35), lit(2.1, 0.45)];
      const home: Spot = { x: 0, z: 0, yaw: -Math.PI / 4 };
      const there: Spot = { x: 0, z: 1.5, yaw: 0.2 };
      // 左の台には右の端が、右の台には左の端が映らない。
      const marks = [
        ...marksOf(0, sides[0]!, 0, panels, home, [0, 3, 4, 5]),
        ...marksOf(1, sides[1]!, 0, panels, home, [2, 3, 4, 5]),
        ...marksOf(0, sides[0]!, 1, parcel, there, [0, 1, 2, 3, 4, 5, 7]),
        ...marksOf(1, sides[1]!, 1, parcel, there, [0, 1, 2, 3, 4, 5, 6]),
      ].map((m) => ({
        ...m,
        px: [m.px[0] + 2 * g(), m.px[1] + 2 * g()] as Mark["px"],
      }));
      const fit = solved(
        [panels, { ...parcel, free: ["width", "height", "depth"] }],
        [unknown, unknown],
        marks
      );
      expect(off(fit.spots[1], there)).toBeLessThan(0.05);
      sides.forEach(({ pos }, i) =>
        expect(
          Math.hypot(...pos.map((n, k) => n - fit.lamps[i]!.pos[k]!))
        ).toBeLessThan(0.6)
      );
    }
  );
});
