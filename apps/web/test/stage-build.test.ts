import { Triangle, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { placed } from "../src/lib/stages/align";
import {
  build,
  type Built,
  type BuiltSolid,
  type Form,
  type Sizes,
} from "../src/lib/stages/build";
import { gap } from "../src/lib/stages/locate";
import { changes, parseStage, type Vec3 } from "../src/lib/stages/model";
import { normalOf, polygons, triangles } from "../src/components/stages/shapes";

type Done = Extract<Built, { ok: true }>;
function made(form: Form, corners: Vec3[], sizes: Sizes = {}): Done {
  const result = build(form, corners, sizes);
  if (!result.ok) throw new Error(result.reason);
  return result;
}
/** 形の座標の点が来る、ステージの位置。角度は保存した度から戻す。 */
const at = ({ pos, rot }: BuiltSolid, p: Vec3) =>
  placed({ pos, rot: rot.map((n) => (n * Math.PI) / 180) as Vec3 }, p);
/** 下の辺の、表から見て左と右の端。 */
const foot = (s: BuiltSolid) =>
  [-1, 1].map((k) =>
    at(s, [
      (k * s.params.w!) / 2,
      -s.params.h! / 2,
      s.kind === "box" ? s.params.d! / 2 : 0,
    ])
  ) as [Vec3, Vec3];
/** 面の表が向く側。 */
const front = (s: BuiltSolid) =>
  at(s, [0, 0, 1]).map((n, i) => n - s.pos[i]!) as Vec3;
const near = (pos: Vec3, want: Vec3, within = 1e-5) =>
  expect(gap(pos, want), `${pos} と ${want}`).toBeLessThan(within);

describe("垂直な壁 (#1364)", () => {
  it("途中の 2 点から、両端を別々に延ばした壁を作る", () => {
    // 測った高さは、壁の下端に影響しない。
    const { solids, edges } = made(
      "wall",
      [
        [1, 1.2, -3],
        [3, 0.9, -3],
      ],
      { bottom: 0.2, height: 2.5, before: 0.5, after: 1.5 }
    );
    expect(solids).toHaveLength(1);
    expect(solids[0]).toMatchObject({
      kind: "plane",
      params: { w: 4, h: 2.5 },
      pos: [2.5, 1.45, -3],
      rot: [0, 0, 0],
    });
    expect(edges).toEqual([
      [
        [0.5, 0.2, -3],
        [4.5, 0.2, -3],
      ],
    ]);
  });

  it("光を受ける側を逆にしても、同じ所に立つ", () => {
    const corners: Vec3[] = [
      [0, 0, 0],
      [1.2, 0, -1.6],
    ];
    const one = made("wall", corners, { height: 2 });
    const other = made("wall", corners, { height: 2, flip: true });
    near(front(one.solids[0]!), [0.8, 0, 0.6]);
    near(front(other.solids[0]!), [-0.8, 0, -0.6]);
    near(one.fronts[0]![1], front(one.solids[0]!));
    near(other.fronts[0]![1], front(other.solids[0]!));
    const [a, b] = foot(one.solids[0]!);
    const [c, d] = foot(other.solids[0]!);
    near(a, d);
    near(b, c);
    near(a, corners[0]!);
  });

  const bent: Vec3[] = [
    [0, 0, 0],
    [2, 0, -1],
    [4.1, 0, -0.7],
    [5, 0, 1.3],
    [7.3, 0, 1.1],
  ];
  it("5 点から 4 枚を作り、共有する角を動かしても隙間ができない", () => {
    for (const third of [bent[2]!, [3.337, 0, -2.123] as Vec3]) {
      const corners = bent.with(2, third);
      const { solids } = made("wall", corners, { height: 3 });
      expect(solids).toHaveLength(4);
      const ends = solids.map(foot);
      ends.forEach(([a, b], i) => {
        near(a, corners[i]!);
        near(b, corners[i + 1]!);
      });
      for (let i = 1; i < 4; i++) near(ends[i - 1]![1], ends[i]![0]);
    }
  });

  it("最後と最初の角をつなぐと、両端の延長は使わない", () => {
    const room: Vec3[] = [
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 3],
      [0, 0, 3],
    ];
    const { solids } = made("wall", room, {
      height: 2.4,
      closed: true,
      before: 1,
      after: 1,
    });
    expect(solids.map((s) => s.params.w)).toEqual([4, 3, 4, 3]);
    near(foot(solids[3]!)[1], room[0]!);
  });

  it("重なる角・交わる壁・折り返した壁を、番号とともに断る", () => {
    const height = 2;
    expect(
      build(
        "wall",
        [
          [0, 0, 0],
          [2, 0, 0],
          [2, 1.5, 0.004],
        ],
        { height }
      )
    ).toEqual({ ok: false, reason: "same", ends: [1, 2] });
    const bow: Vec3[] = [
      [0, 0, 0],
      [2, 0, 2],
      [2, 0, 0],
      [0, 0, 2],
    ];
    expect(build("wall", bow, { height })).toEqual({
      ok: false,
      reason: "cross",
      edges: [0, 2],
    });
    expect(
      build(
        "wall",
        [
          [0, 0, 0],
          [3, 0, 0],
          [1, 0, 0],
        ],
        { height }
      )
    ).toEqual({ ok: false, reason: "cross", edges: [0, 1] });
    // 延ばした先でぶつかるときも断る。
    const hook: Vec3[] = [
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 2],
      [2, 0, 0.5],
    ];
    expect(made("wall", hook, { height }).solids).toHaveLength(3);
    expect(build("wall", hook, { height, after: 3 })).toMatchObject({
      reason: "cross",
      edges: [0, 2],
    });
    // まっすぐ続く壁と、始めの角へ戻る壁は、重なりではない。
    expect(
      made(
        "wall",
        [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0.003],
        ],
        { height }
      ).solids
    ).toHaveLength(2);
    expect(
      made(
        "wall",
        [
          [0, 0, 0],
          [2, 0, 0],
          [2, 0, 2],
          [0, 0, 0.004],
        ],
        { height }
      ).solids
    ).toHaveLength(3);
  });

  it("足りない角と高さを知らせる", () => {
    expect(build("wall", [[0, 0, 0]], {})).toEqual({
      ok: false,
      reason: "few",
      need: 1,
    });
    expect(build("wall", bent, {})).toEqual({
      ok: false,
      reason: "size",
      missing: "height",
    });
  });
});

describe("床に置いた箱 (#1364)", () => {
  const P: Vec3 = [1.2, 0, 0.8];
  const Q: Vec3 = [2, 0, 1.4];
  it("測った辺のどちら側にも、同じ大きさの箱を作る", () => {
    const sizes = { depth: 0.5, height: 0.9 };
    const one = made("box", [P, Q], sizes).solids[0]!;
    const other = made("box", [P, Q], { ...sizes, flip: true }).solids[0]!;
    for (const s of [one, other]) {
      expect(s.kind).toBe("box");
      expect(s.params).toEqual({ w: 1, h: 0.9, d: 0.5 });
      expect(s.pos[1]).toBe(0.45);
      // 手前の面が、測った辺の上に立つ。
      const ends = foot(s);
      const [a] = ends.sort((x, y) => x[0] - y[0]);
      near(a!, P);
      near(ends[1]!, Q);
    }
    near(one.pos, [1.75, 0.45, 0.9]);
    near(other.pos, [1.45, 0.45, 1.3]);
  });

  it("隣の角を測ると奥行きと側が決まり、直角に整えた差 10 mm を示す", () => {
    const { solids, misses } = made("box", [P, Q, [1.708, 0, 1.806]], {
      height: 0.9,
      // 隣の角があれば、入れたままの奥行きと側は使わない。
      depth: 3,
    });
    expect(solids[0]!.params).toEqual({ w: 1, h: 0.9, d: 0.5 });
    near(solids[0]!.pos, [1.45, 0.45, 1.3]);
    expect(misses).toEqual([
      expect.closeTo(0, 9),
      expect.closeTo(0, 9),
      expect.closeTo(0.01, 9),
    ]);
  });

  it("底の角の高さがそろわなければ、平均に置いて差を示す", () => {
    const { solids, misses } = made("box", [P, [2, 0.02, 1.4]], {
      depth: 0.5,
      height: 1,
    });
    expect(solids[0]!.pos[1]).toBeCloseTo(0.51, 9);
    expect(misses).toEqual([expect.closeTo(0.01, 9), expect.closeTo(0.01, 9)]);
  });

  it("形にならない角と、足りない寸法を知らせる", () => {
    const size = { depth: 1, height: 1 };
    expect(build("box", [P, [1.2, 1, 0.8]], size)).toEqual({
      ok: false,
      reason: "same",
      ends: [0, 1],
    });
    expect(build("box", [P, Q, Q], size)).toMatchObject({ ends: [1, 2] });
    expect(build("box", [P, Q, [2.8, 0, 2.001]], size)).toEqual({
      ok: false,
      reason: "line",
    });
    expect(build("box", [P, Q], { height: 1 })).toMatchObject({
      missing: "depth",
    });
    expect(build("box", [P, Q], { depth: 1 })).toMatchObject({
      missing: "height",
    });
  });
});

describe("傾いた長方形の板 (#1364)", () => {
  /** 4 つの角が、形の角のどれかに重なるか。 */
  const corners = (s: BuiltSolid) =>
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([x, y]) =>
      at(s, [(x! * s.params.w!) / 2, (y! * s.params.h!) / 2, 0])
    );
  const holds = (s: BuiltSolid, p: Vec3) =>
    expect(Math.min(...corners(s).map((c) => gap(c, p)))).toBeLessThan(1e-5);

  it("傾きも向きもある板で、4 つ目の角を求めて表裏を選べる", () => {
    const P: Vec3 = [1, 0.3, 2];
    // 直交する 2 辺。長さは 3 と 1.5。
    const Q: Vec3 = [3, 1.3, 0];
    const R: Vec3 = [Q[0] + 0.5, Q[1] + 1, Q[2] + 1];
    const one = made("plate", [P, Q, R]);
    expect(one.misses[2]).toBeCloseTo(0, 9);
    const s = one.solids[0]!;
    expect([s.params.w, s.params.h].sort()).toEqual([1.5, 3]);
    for (const p of [P, Q, R, [1.5, 1.3, 3] as Vec3]) holds(s, p);
    const back = made("plate", [P, Q, R], { flip: true }).solids[0]!;
    for (const p of [P, Q, R]) holds(back, p);
    near(front(back), front(s).map((n) => -n) as Vec3);
    near(one.fronts[0]![1], front(s));
    // 作品の上が、高いほうを向く。
    for (const x of [s, back])
      expect(at(x, [0, 1, 0])[1]).toBeGreaterThan(x.pos[1]);
  });

  it("床に寝かせた板も、直角から外れた角も扱う", () => {
    const { solids, misses } = made("plate", [
      [0, 0.5, 0],
      [0, 0.5, 2],
      [1, 0.5, 2.03],
    ]);
    const s = solids[0]!;
    near(front(s), [0, 1, 0]);
    expect(s.pos).toEqual([0.5, 0.5, 1]);
    expect(misses).toEqual([0, 0, expect.closeTo(0.03, 9)]);
  });

  it("一直線に並ぶ角と、重なる角を断る", () => {
    const P: Vec3 = [0, 0, 0];
    expect(build("plate", [P, [1, 1, 0], [2, 2, 0.001]], {})).toEqual({
      ok: false,
      reason: "line",
    });
    expect(build("plate", [P, [1, 0, 0], [1, 0, 0]], {})).toEqual({
      ok: false,
      reason: "same",
      ends: [1, 2],
    });
    expect(build("plate", [P, [1, 0, 0]], {})).toMatchObject({ need: 1 });
  });
});

describe("輪郭から作る面と台 (#1142)", () => {
  /** へこんだ角のある L 字。真上から見て左回り。 */
  const L: Vec3[] = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 0, -0.5],
    [0.5, 0, -0.5],
    [0.5, 0, -1.5],
    [0, 0, -1.5],
  ];
  const lift = (points: Vec3[], y: number) =>
    points.map(([x, , z]): Vec3 => [x, y, z]);
  const area = (points: Vector3[]) => {
    const list = triangles(points);
    let sum = 0;
    for (let i = 0; i < list.length; i += 3)
      sum += new Triangle(list[i]!, list[i + 1]!, list[i + 2]!).getArea();
    return sum;
  };

  it("L 字の底から、へこみを埋めない上面と 6 枚の側面を作る", () => {
    // 回る向きを逆に測っても、同じ所に立つ。
    for (const corners of [L, [...L].reverse()]) {
      const { solids, misses } = made("column", lift(corners, 0.1), {
        height: 0.8,
      });
      expect(Math.max(...misses)).toBeCloseTo(0, 9);
      const s = solids[0]!;
      const faces = polygons(s);
      expect(faces.map(([key]) => key)).toEqual("上123456".split(""));
      const [, top] = faces[0]!;
      const placedTop = top.map((p) => at(s, p.toArray()));
      for (const p of lift(L, 0.9))
        expect(Math.min(...placedTop.map((q) => gap(q, p)))).toBeLessThan(1e-5);
      expect(area(top)).toBeCloseTo(1.5, 5);
      // どの面も外を向く。閉じた立体なら、面積で重み付けした向きの和は底の分だけ残る。
      const total = new Vector3();
      for (const [, points] of faces)
        total.addScaledVector(normalOf(points), area(points));
      expect(total.distanceTo(new Vector3(0, 1.5, 0))).toBeLessThan(1e-5);
    }
  });

  it("床・天井・壁に、表を選べる多角形の面を作る", () => {
    const floor = made("outline", lift(L, 0.2)).solids[0]!;
    near(front(floor), [0, 1, 0]);
    const ceiling = made("outline", lift(L, 0.2), { flip: true }).solids[0]!;
    near(front(ceiling), [0, -1, 0]);
    for (const s of [floor, ceiling]) {
      const [, points] = polygons(s)[0]!;
      expect(area(points)).toBeCloseTo(1.5, 5);
      expect(normalOf(points).z).toBeCloseTo(1, 9);
      for (const p of lift(L, 0.2))
        expect(
          Math.min(...points.map((q) => gap(at(s, q.toArray()), p)))
        ).toBeLessThan(1e-5);
    }
    // 斜めの三角形では、作品の上が高いほうを向く。
    const wall = made("outline", [
      [0, 0, 0],
      [1, 0, 1],
      [0.5, 2, 1],
    ]).solids[0]!;
    expect(at(wall, [0, 1, 0])[1]).toBeGreaterThan(wall.pos[1]);
  });

  it("同じ平面から外れた点は、平らに整えた差を示す", () => {
    const { misses } = made("outline", [
      [0, 0, 0],
      [1, 0.02, 0],
      [1, 0, -1],
      [0, 0.02, -1],
    ]);
    for (const m of misses) expect(m).toBeCloseTo(0.01, 4);
  });

  it("交わる輪郭・一直線の点・重なる点を、番号とともに断る", () => {
    const bow: Vec3[] = [
      [0, 0, 0],
      [1, 0, 1],
      [1, 0, 0],
      [0, 0, 1],
    ];
    for (const form of ["outline", "column"] as const) {
      expect(build(form, bow, { height: 1 })).toEqual({
        ok: false,
        reason: "cross",
        edges: [0, 2],
      });
      expect(
        build(
          form,
          [
            [0, 0, 0],
            [1, 0, 0],
            [3, 0, 0.004],
          ],
          { height: 1 }
        )
      ).toEqual({ ok: false, reason: "line" });
      expect(build(form, [...L, [0, 0, 0.003]], { height: 1 })).toMatchObject({
        reason: "same",
        ends: [6, 0],
      });
    }
    expect(build("column", L, {})).toMatchObject({ missing: "height" });
  });

  it("保存した輪郭を読み戻せて、形が変われば版が進む。壊れた輪郭は受け付けない", () => {
    const [solid] = made("column", L, { height: 0.8 }).solids;
    const stage = (outline: unknown) => ({
      name: "展示室",
      visibility: "public",
      scene: {
        seat: [0, 0, 0],
        solids: [{ ...solid, code: "A", name: "台", outline }],
        rooms: [],
        projectors: [
          {
            pos: [0, 3, 3],
            target: [0, 0, 0],
            width: 1920,
            height: 1080,
            throwRatio: 1,
            mount: "天井",
          },
        ],
      },
    });
    const { scene } = parseStage(stage(solid!.outline));
    expect(scene.solids[0]!.outline).toEqual(solid!.outline);
    const moved = structuredClone(scene);
    moved.solids[0]!.outline![0]![0] -= 0.1;
    expect(changes(scene, moved)).toEqual({ shape: true, projection: true });
    for (const bad of [
      undefined,
      [],
      solid!.outline!.slice(0, 2),
      [...solid!.outline!].reverse(),
      [
        [0, 0],
        [1, 1],
        [1, 0],
        [0, 1],
      ],
      [
        [0, 0],
        [1, 0],
        ["1", 1],
      ],
    ])
      expect(() => parseStage(stage(bad))).toThrow();
  });
});
