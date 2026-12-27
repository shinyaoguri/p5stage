import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  calibrate,
  project,
  type Calibration,
  type Match,
  type Optics,
  type Pixel,
} from "../src/lib/stages/calibrate";
import { gap } from "../src/lib/stages/locate";
import type { Vec3 } from "../src/lib/stages/model";

const truth: Optics = {
  pos: [0.4, 2.6, 2.3],
  rot: [-0.32, 0.12, 0.03],
  throwRatio: 1.25,
  shiftV: 0.1,
  width: 1920,
  height: 1080,
};
/** 置いたつもりの設定。実物とは位置も向きも違う。 */
const guess: Optics = {
  ...truth,
  pos: [0, 2.85, 2.9],
  rot: [-0.2, 0, 0],
};
const wall: Vec3[] = [
  [-1.2, 0.8, -2],
  [1.4, 0.8, -2],
  [1.4, 2.1, -2],
  [-1.2, 2.1, -2],
];
const box: Vec3[] = [
  [-0.5, 1.4, -0.9],
  [0.5, 1.4, -0.9],
  [0.5, 1.4, -1.6],
  [-0.4, 0.9, -0.9],
];
const seen = (o: Optics, at: Vec3) => project(o, at)!;
const match = (points: Vec3[], from = truth): Match[] =>
  points.map((at) => ({ at, px: seen(from, at) }));
const reach: Vec3[] = [...wall, ...box, [0, 1, -1.2]];

/** 再現できる正規乱数。 */
function noise(seed: number) {
  let n = seed;
  const next = () => {
    n = (Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
    n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
    return ((n ^ (n >>> 15)) >>> 0) / 2 ** 32;
  };
  return () =>
    Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next());
}
function fitted(matches: Match[], now: Optics, known: boolean): Calibration {
  const result = calibrate(matches, now, known, reach);
  if (!result.ok) throw new Error(result.reason);
  return result.fit;
}
/** 計算に使っていない点で、映る位置がどれだけ違うか。 */
const checked = (fit: Calibration, points: Vec3[], real = truth) => {
  const squares = points.map((at) => {
    const [a, b] = [seen({ ...truth, ...fit }, at), seen(real, at)];
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  });
  return Math.sqrt(squares.reduce((sum, n) => sum + n, 0) / squares.length);
};
const CHECK: Vec3[] = [
  [-1, 1.2, -1.2],
  [1, 1, -1.4],
  [0.2, 1.9, -1],
];

describe("プロジェクタの設定の推定 (#1122)", () => {
  it("映る画素は、模擬投影と同じ投影で求める", () => {
    // stage-editor-scene.ts の updateCamera と同じ組み立て。
    const c = new PerspectiveCamera(30, 1, 0.05, 50);
    c.aspect = truth.width / truth.height;
    c.fov =
      (2 * Math.atan(1 / (2 * truth.throwRatio) / c.aspect) * 180) / Math.PI;
    c.position.set(...truth.pos);
    c.rotation.set(...truth.rot, "YXZ");
    c.updateProjectionMatrix();
    c.projectionMatrix.elements[9] = 2 * truth.shiftV;
    c.updateMatrixWorld(true);
    for (const at of reach) {
      const p = new Vector3(...at).project(c);
      const [x, y] = seen(truth, at);
      expect(x).toBeCloseTo(((p.x + 1) / 2) * truth.width, 6);
      expect(y).toBeCloseTo(((1 - p.y) / 2) * truth.height, 6);
    }
    expect(project(truth, [0.4, 2.6, 6])).toBeNull();
  });

  it("レンズの値が分かれば 5 点、分からなければ 8 点から元の設定を再現する", () => {
    const known = fitted(match([...wall, box[0]!]), guess, true);
    const unknown = fitted(
      match([...wall, ...box]),
      { ...guess, throwRatio: 2, shiftV: 0 },
      false
    );
    for (const fit of [known, unknown]) {
      expect(gap(fit.pos, truth.pos)).toBeLessThan(1e-4);
      expect(gap(fit.rot, truth.rot)).toBeLessThan(1e-4);
      expect(fit.throwRatio).toBeCloseTo(1.25, 4);
      expect(fit.shiftV).toBeCloseTo(0.1, 4);
      expect(fit.rms).toBeLessThan(0.01);
      expect(fit.suspect).toBeNull();
      expect(checked(fit, CHECK)).toBeLessThan(0.05);
    }
    expect(known.throwRatio).toBe(guess.throwRatio);
  });

  it("今の配置が実物と逆側にあっても見つける", () => {
    const far: Optics = {
      ...guess,
      pos: [3, 0.5, -6],
      rot: [0.4, 2.8, 0],
    };
    expect(
      gap(fitted(match([...wall, ...box]), far, false).pos, truth.pos)
    ).toBeLessThan(1e-3);
  });

  it("奥行きの差が小さいほど、使っていない点のずれと、その目安が大きくなる", () => {
    // 検討メモの数値実験と同じ配置。1 px の誤差を入れて、使っていない 4 点を見る。
    const real: Optics = {
      ...truth,
      pos: [0, 1.5, 2],
      rot: [0, 0, 0],
      shiftV: 0,
    };
    const start: Optics = {
      ...real,
      pos: [0.05, 1.55, 2.2],
      rot: [-0.02, 0.01, 0.01],
      throwRatio: 1.3,
      shiftV: 0.02,
    };
    const grid = (x: number, y: number, z: number): Vec3[] =>
      [-1, 1].flatMap((a) => [-1, 1].map((b): Vec3 => [a * x, 1.5 + b * y, z]));
    const check = grid(1, 0.5, -1);
    const medians = [0.1, 0.5, 1].map((depth) => {
      const points = [...grid(1.45, 0.8, -2), ...grid(0.76, 0.42, -2 + depth)];
      const random = noise(depth * 1000 + 7);
      const runs = Array.from({ length: 25 }, () => {
        const matches = match(points, real).map(({ at, px }) => ({
          at,
          px: px.map((n) => n + random()) as Pixel,
        }));
        const result = calibrate(matches, start, false, check);
        if (!result.ok) throw new Error(result.reason);
        return {
          off: checked(result.fit, check, real),
          rms: result.fit.rms,
          spread: result.fit.spread,
        };
      });
      const middle = (key: "off" | "rms" | "spread") =>
        runs.map((r) => r[key]).sort((a, b) => a - b)[12]!;
      return [middle("rms"), middle("off"), middle("spread")] as const;
    });
    const [thin, half, deep] = medians as [
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
    ];
    // 合わせた点のずれは、どの奥行きでもほとんど変わらない。
    for (const [rms] of medians) expect(rms).toBeLessThan(1.5);
    expect(thin[1]).toBeGreaterThan(half[1] * 2);
    expect(half[1]).toBeGreaterThan(deep[1]);
    // 目安は、実際のずれを小さく見せない。
    for (const [, off, spread] of medians) expect(spread).toBeGreaterThan(off);
    expect(thin[2]).toBeGreaterThan(deep[2] * 3);
  });

  it("足りない点・一直線・1 枚の壁だけの点では、求めずに理由を返す", () => {
    expect(calibrate(match(wall), guess, false, reach)).toEqual({
      ok: false,
      reason: "few",
      need: 2,
    });
    expect(calibrate(match(wall.slice(1)), guess, true, reach)).toMatchObject({
      need: 1,
    });
    const line = [0, 1, 2, 3, 4, 5].map((n): Vec3 => [
      -1 + n * 0.4,
      1,
      -2 + n * 0.1,
    ]);
    expect(calibrate(match(line), guess, true, reach)).toMatchObject({
      reason: "line",
    });
    const flat = [...wall, [0, 1.5, -2], [0.5, 1, -2]] as Vec3[];
    expect(calibrate(match(flat), guess, false, reach)).toMatchObject({
      reason: "flat",
    });
    // レンズの値が分かれば、壁だけでも位置と向きは決まる。
    expect(gap(fitted(match(flat), guess, true).pos, truth.pos)).toBeLessThan(
      1e-3
    );
  });

  it("平らな面の点だけで別の置き方もほとんど同じに映るときは、決め打ちしない", () => {
    // 正面から遠い小さな面では、左右のどちらへ傾けて見ても画素の並びがほとんど変わらない。
    const small = [
      [-0.3, 1.2, -2],
      [0.3, 1.2, -2],
      [0.3, 1.8, -2],
      [-0.3, 1.8, -2],
    ] as Vec3[];
    const real: Optics = {
      ...truth,
      pos: [1.2, 1.5, 6],
      rot: [0, 0.15, 0],
      shiftV: 0,
    };
    const matches = match(small, real).map(({ at, px }) => ({
      at,
      px: px.map(Math.round) as Pixel,
    }));
    expect(
      calibrate(matches, { ...real, pos: [0, 1.5, 6] }, true, reach)
    ).toEqual({
      ok: false,
      reason: "twofold",
    });
  });

  it("1 点の取り違えを見分け、採寸の 1 cm の違いはずれに表す", () => {
    const points = [...wall, ...box, [0, 1.5, -2], [0.9, 1.1, -1.2]] as Vec3[];
    const wrong = match(points);
    wrong[5] = { at: wrong[5]!.at, px: seen(truth, box[2]!) };
    const result = calibrate(wrong, guess, true, reach);
    const suspect = result.ok
      ? result.fit.suspect
      : result.reason === "mismatch"
        ? result.suspect
        : null;
    expect(suspect).toBe(5);

    const slipped = match(points).map((m, i) =>
      i === 6 ? { ...m, at: [m.at[0] + 0.01, m.at[1], m.at[2]] as Vec3 } : m
    );
    const fit = fitted(slipped, guess, true);
    expect(fit.rms).toBeGreaterThan(0.5);
    expect(fit.spread).toBeGreaterThan(checked(fit, CHECK));

    const swapped = match(points).map((m, i, all) => ({
      ...m,
      px: all[(i * 7 + 3) % all.length]!.px,
    }));
    expect(calibrate(swapped, guess, true, reach)).toMatchObject({
      ok: false,
      reason: "mismatch",
    });
  });
});
