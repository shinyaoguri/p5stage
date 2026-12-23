import { describe, expect, it } from "vitest";
import {
  gap,
  LIMIT,
  locate,
  offsets,
  type Anchor,
  type Candidate,
} from "../src/lib/stages/locate";
import type { Vec3 } from "../src/lib/stages/model";

/** 点までの距離を測った値として渡す。errors は測り違い (m)。 */
const measure = (points: Vec3[], to: Vec3, errors: number[] = []): Anchor[] =>
  points.map((pos, i) => ({
    pos,
    distance: gap(pos, to) + (errors[i] ?? 0),
  }));
function found(anchors: Anchor[], height?: number): Candidate[] {
  const result = locate(anchors, height);
  if (!result.ok) throw new Error(result.reason);
  return result.candidates;
}
const near = (pos: Vec3, want: Vec3, within = 1e-6) =>
  expect(gap(pos, want), `${pos} と ${want}`).toBeLessThan(within);

const A: Vec3 = [1, 0, 2];
const B: Vec3 = [6, 0, 2];
const C: Vec3 = [2.5, 0, -2];
const HIGH: Vec3 = [4, 2.6, -1];

describe("床の 2 点からの距離 (#1130)", () => {
  it("AB 5 m・AP 3 m・BP 4 m は、B の向きに 1.8 m、線の両側 2.4 m の 2 つになる", () => {
    const candidates = found(
      [
        { pos: A, distance: 3 },
        { pos: B, distance: 4 },
      ],
      0
    );
    expect(candidates).toHaveLength(2);
    const sides = candidates.map((c) => offsets(A, B, c.pos)!);
    for (const { ahead } of sides) expect(ahead).toBeCloseTo(1.8, 6);
    expect(sides.map((s) => s.left).sort()).toEqual([
      expect.closeTo(-2.4, 6),
      expect.closeTo(2.4, 6),
    ]);
    for (const c of candidates) {
      expect(c.pos[1]).toBe(0);
      expect(Math.max(...c.misses.map(Math.abs))).toBeLessThan(1e-6);
    }
  });

  it("左右は A から B を向いて決まり、基準線が斜めでも変わらない", () => {
    // +X を向くと、左は奥 (-Z)。
    expect(offsets([0, 0, 0], [5, 0, 0], [1, 9, -2])).toEqual({
      ahead: 1,
      left: 2,
    });
    // 奥を向くと、左は -X。
    expect(offsets([0, 0, 0], [0, 0, -5], [-2, 0, -1])).toEqual({
      ahead: 1,
      left: 2,
    });
    expect(offsets([0, 0, 0], [0, 3, 0], [1, 0, 0])).toBeNull();
  });

  it("高さの違う点から測っても、床からの高さを固定して解く", () => {
    const p: Vec3 = [3, 0.9, 0.5];
    const candidates = found(measure([A, HIGH], p), 0.9);
    expect(candidates).toHaveLength(2);
    near(candidates.find((c) => gap(c.pos, p) < 0.1)!.pos, p);
    for (const c of candidates) expect(c.pos[1]).toBe(0.9);
  });

  it("線から離れた 3 点目があれば、どちら側かが 1 つに決まる", () => {
    const p: Vec3 = [3, 0, 4.4];
    const candidates = found(measure([A, B, C], p), 0);
    expect(candidates).toHaveLength(1);
    near(candidates[0]!.pos, p);
  });
});

describe("高さを使わない距離 (#1130)", () => {
  it("同じ平面にない 4 点から、いろいろな位置を再現する", () => {
    for (const p of [
      [3, 1.2, 0.5],
      [-2, 0, 5],
      [4, 2.8, 3],
      [2.5, 0.4, -1.9],
      // 基準点そのものを測っても解ける。
      HIGH,
    ] as Vec3[]) {
      const candidates = found(measure([A, B, C, HIGH], p));
      expect(candidates, String(p)).toHaveLength(1);
      near(candidates[0]!.pos, p, 1e-5);
    }
  });

  it("床の 3 点では、床の上と下の 2 つが残る", () => {
    const p: Vec3 = [3, 2.4, 0.5];
    const heights = found(measure([A, B, C], p)).map((c) => c.pos[1]);
    expect(heights.sort()).toEqual([
      expect.closeTo(-2.4, 6),
      expect.closeTo(2.4, 6),
    ]);
  });

  it("4 点目を足しても同じ平面なら、2 つのまま残す", () => {
    const p: Vec3 = [3, 2.4, 0.5];
    expect(found(measure([A, B, C, [5, 0, 5]], p))).toHaveLength(2);
  });

  it("点を余分に測ると、測り違いが距離のずれと位置の誤差に表れる", () => {
    const p: Vec3 = [3, 1.2, 0.5];
    const points = [A, B, C, HIGH, [0, 1.5, 5]] as Vec3[];
    const [exact] = found(measure(points, p));
    expect(Math.max(...exact!.misses.map(Math.abs))).toBeLessThan(1e-6);
    const [off] = found(measure(points, p, [0, 0.03]));
    expect(Math.max(...off!.misses.map(Math.abs))).toBeGreaterThan(0.005);
    // 長く測ったので、計算した距離は採寸より短い。
    expect(off!.misses[1]).toBeLessThan(0);
    expect(off!.spread).toBeGreaterThan(exact!.spread);
    expect(gap(off!.pos, p)).toBeLessThan(0.03);
  });
});

describe("位置を決められない入力 (#1130)", () => {
  it("足りない点の数を返す", () => {
    const p: Vec3 = [3, 0, 0];
    expect(locate([])).toEqual({ ok: false, reason: "few", need: 3 });
    expect(locate(measure([A, B], p))).toMatchObject({ need: 1 });
    expect(locate(measure([A], p), 0)).toMatchObject({ need: 1 });
  });

  it("一直線に並ぶ 3 点は、高さが分からなければ決まらない", () => {
    const line: Vec3[] = [A, B, [3, 0, 2.01]];
    const p: Vec3 = [3, 1, 0];
    expect(locate(measure(line, p))).toMatchObject({ reason: "line" });
    // 高さが分かれば、同じ 3 点で線の両側まで絞れる。
    expect(found(measure([A, B, [3, 0, 2]], p), 1)).toHaveLength(2);
  });

  it("真上から見て重なる点や同じ点は、2 点に数えても決まらない", () => {
    const p: Vec3 = [3, 0, 0];
    expect(locate(measure([A, [1, 2.5, 2]], p), 0)).toMatchObject({
      reason: "line",
    });
    expect(locate(measure([A, A, A], p))).toMatchObject({ reason: "line" });
  });

  it("届かない距離や、高さの差より短い距離は、ずれを付けて断る", () => {
    const short = locate(
      [
        { pos: A, distance: 1 },
        { pos: B, distance: 1 },
      ],
      0
    );
    // 5 m 離れた 2 点から 1 m ずつでは、あわせて 3 m 足りない。
    expect(short).toMatchObject({ ok: false, reason: "mismatch" });
    if (!short.ok && short.reason === "mismatch")
      expect(short.misses).toEqual([
        expect.closeTo(1.5, 4),
        expect.closeTo(1.5, 4),
      ]);
    const low = locate(
      [
        { pos: HIGH, distance: 1 },
        { pos: A, distance: 3 },
      ],
      0
    );
    expect(low).toMatchObject({ reason: "mismatch" });
    // 1 本を 50 cm 間違えても、4 点ではどの距離のずれも 5 cm に届かない。それでも断る。
    const wrong = measure([A, B, C, HIGH], [3, 1.2, 0.5], [0, 0, 0.5]);
    expect(locate(wrong)).toMatchObject({ reason: "mismatch" });
  });

  it("巻尺の誤差で少し届かないだけなら、線の上の位置とずれを返す", () => {
    const pair = (distance: number) => [
      { pos: A, distance },
      { pos: B, distance },
    ];
    const [c, ...rest] = found(pair(2.497), 0);
    expect(rest).toEqual([]);
    near(c!.pos, [3.5, 0, 2], 1e-3);
    expect(c!.misses[0]).toBeCloseTo(0.003, 5);
    // 境目: ずれの見積もり (2 本の二乗和の平方根) が LIMIT までは候補にし、超えたら断る。
    const edge = LIMIT / Math.SQRT2;
    expect(locate(pair(2.5 - edge + 0.001), 0).ok).toBe(true);
    expect(locate(pair(2.5 - edge - 0.001), 0).ok).toBe(false);
  });
});

describe("位置の不確かさ (#1130)", () => {
  it("広く囲む点では小さく、線の近くや固まった点では大きい", () => {
    const [good] = found(measure([A, B, C], [3, 0, 0]), 0);
    expect(good!.spread).toBeGreaterThan(0.004);
    expect(good!.spread).toBeLessThan(0.01);
    // 線の上では、5 mm の違いが横に 10 cm を超える動きになる。
    const [edge] = found(measure([A, B], [3.5, 0, 2]), 0);
    expect(edge!.spread).toBeGreaterThan(0.1);
    const cluster: Vec3[] = [A, [1.2, 0, 2], [1, 0, 2.2]];
    const [far] = found(measure(cluster, [6, 0, -3]), 0);
    expect(far!.spread).toBeGreaterThan(LIMIT);
  });
});
