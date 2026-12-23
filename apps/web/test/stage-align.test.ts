import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  align,
  type Fit,
  type Pair,
  type Pose,
  type Turn,
} from "../src/lib/stages/align";
import { gap, LIMIT } from "../src/lib/stages/locate";
import type { Vec3 } from "../src/lib/stages/model";

const deg = THREE.MathUtils.degToRad;
const toDeg = THREE.MathUtils.radToDeg;
const pose = (pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0]): Pose => ({
  pos,
  rot: rot.map(deg) as Vec3,
});
/** 画面と同じ three.js の回し方で、物の座標をステージの座標に直す。 */
function placed({ pos, rot }: Pose, p: Vec3): Vec3 {
  return new THREE.Vector3(...p)
    .applyEuler(new THREE.Euler(...rot, "YXZ"))
    .add(new THREE.Vector3(...pos))
    .toArray();
}
const box = (w: number, h: number, d: number): Vec3[] =>
  [-w / 2, w / 2].flatMap((x) =>
    [-h / 2, h / 2].flatMap((y) =>
      [-d / 2, d / 2].map((z) => [x, y, z] as Vec3)
    )
  );
/** real に置いた実物を測る。errors は点ごとの測り違い。 */
const survey = (points: Vec3[], real: Pose, errors: Vec3[] = []): Pair[] =>
  points.map((pos, i) => ({
    pos,
    at: placed(real, pos).map((n, k) => n + (errors[i]?.[k] ?? 0)) as Vec3,
  }));
const CASE = box(1, 0.9, 0.6);
function fit(pairs: Pair[], now: Pose, turn: Turn, reach = CASE): Fit {
  const result = align(pairs, now, turn, reach);
  if (!result.ok) throw new Error(result.reason);
  return result.fit;
}
const near = (pos: Vec3, want: Vec3, within = 1e-5) =>
  expect(gap(pos, want), `${pos} と ${want}`).toBeLessThan(within);

describe("向きを固定して置く (#1132)", () => {
  it("1 点を合わせると、回転の値を変えずに移動だけする", () => {
    const now = pose([3, 1, -2], [12, 34.5, -7]);
    const corner: Vec3 = [-0.5, -0.45, -0.3];
    const got = fit([{ pos: corner, at: [1.2, 0, 0.8] }], now, "fixed");
    expect(got.rot).toBe(now.rot);
    near(placed(got, corner), [1.2, 0, 0.8]);
  });

  it("点を足すと、すべての点のずれが小さくなる所へ平均する", () => {
    const got = fit(
      survey(CASE.slice(0, 2), pose([1, 0, 0]), [
        [0.02, 0, 0],
        [-0.02, 0, 0],
      ]),
      pose(),
      "fixed"
    );
    near(got.pos, [1, 0, 0]);
    expect(got.misses).toEqual([
      expect.closeTo(0.02, 5),
      expect.closeTo(0.02, 5),
    ]);
    expect(got.rms).toBeCloseTo(0.02, 5);
  });
});

describe("水平に回して置く (#1132)", () => {
  const P: Vec3 = [-0.5, -0.45, -0.3];
  const Q: Vec3 = [0.5, -0.45, -0.3];
  const example: Pair[] = [
    { pos: P, at: [1.2, 0, 0.8] },
    { pos: Q, at: [2, 0, 1.4] },
  ];

  it("幅 1,000 mm の箱の奥の 2 角を測ると、Y 軸の回転が約 −36.87° になり両方の角が重なる", () => {
    const got = fit(example, pose([0, 0.45, 0]), "level");
    expect(toDeg(got.rot[1])).toBeCloseTo(-36.8699, 4);
    near(placed(got, P), [1.2, 0, 0.8]);
    near(placed(got, Q), [2, 0, 1.4]);
    expect(got.rms).toBeLessThan(1e-5);
    // 保存する値に、計算の端数を残さない。
    expect(got.pos).toEqual([1.42, 0.45, 1.34]);
  });

  it("今の向きがどこからでも同じ所に着き、傾きは値ごと残る", () => {
    const real = pose([2, 0.8, -1], [20, 160, -15]);
    for (const y of [0, 90, 179, -170]) {
      const now = pose([0, 0, 0], [20, y, -15]);
      const got = fit(survey([P, Q, CASE[7]!], real), now, "level");
      expect(got.rot[0]).toBe(now.rot[0]);
      expect(got.rot[2]).toBe(now.rot[2]);
      expect(toDeg(got.rot[1])).toBeCloseTo(160, 4);
      near(got.pos, real.pos);
    }
  });

  it("上下に重なる 2 点と、真上から見てほぼ重なる 2 点では向きを決めない", () => {
    for (const top of [
      [-0.5, 0.45, -0.3],
      [-0.485, 0.45, -0.3],
    ] as Vec3[])
      expect(
        align(survey([P, top], pose([1, 0, 1])), pose(), "level", CASE)
      ).toEqual({ ok: false, reason: "line" });
  });

  it("実測に同じ位置を入れたときも向きを決めない", () => {
    const close: Vec3 = [P[0] + 0.03, P[1], P[2]];
    const at: Vec3 = [1, 0, 1];
    expect(
      align(
        [
          { pos: P, at },
          { pos: close, at },
        ],
        pose(),
        "level",
        CASE
      )
    ).toEqual({ ok: false, reason: "line" });
  });

  it("近い 2 点では、巻尺の誤差で物の端が大きく動くことを知らせる", () => {
    const close = survey([P, [P[0] + 0.04, P[1], P[2]]], pose());
    expect(fit(close, pose(), "level").spread).toBeGreaterThan(LIMIT);
    expect(fit(example, pose(), "level").spread).toBeLessThan(0.01);
    // 同じ 2 点でも、大きな物ほど端の動きは大きい。
    const pair = survey([P, [P[0] + 0.2, P[1], P[2]]], pose());
    expect(fit(pair, pose(), "level").spread).toBeLessThan(LIMIT);
    expect(fit(pair, pose(), "level", box(8, 3, 0.1)).spread).toBeGreaterThan(
      LIMIT
    );
  });

  it("実測の誤差の目安が大きければ、置いた後の誤差にも表れる", () => {
    const vague = example.map((p) => ({ ...p, spread: 0.06 }));
    expect(fit(vague, pose(), "level").spread).toBeGreaterThan(LIMIT);
  });

  it("2 点の間隔が模型と合わなければ、置かずにどの 2 点が何 m 違うかを返す", () => {
    const wrong = [example[0]!, { pos: Q, at: [2.08, 0, 1.46] as Vec3 }];
    const got = align(wrong, pose(), "level", CASE);
    expect(got).toMatchObject({
      ok: false,
      reason: "size",
      ends: [0, 1],
      model: 1,
      measured: expect.closeTo(1.1, 6),
    });
    // 巻尺の誤差の範囲なら置ける。
    const slight = [example[0]!, { pos: Q, at: [2.016, 0, 1.412] as Vec3 }];
    expect(fit(slight, pose(), "level").rms).toBeCloseTo(0.01, 4);
  });

  it("実物が傾いていれば、自由に回すと合うことを返す", () => {
    const real = pose([1, 0.5, 1], [0, 30, 25]);
    const pairs = survey([P, Q, CASE[7]!], real);
    expect(align(pairs, pose(), "level", CASE)).toMatchObject({
      ok: false,
      reason: "turn",
      turn: "free",
    });
    expect(
      align(survey([P, Q], pose([1, 0, 0], [0, 40, 0])), pose(), "fixed", CASE)
    ).toMatchObject({ ok: false, reason: "turn", turn: "level" });
  });
});

describe("自由に回して置く (#1132)", () => {
  const real = pose([2.4, 1.1, -0.7], [35, -120, 50]);
  const three: Vec3[] = [
    [-0.5, -0.45, 0.3],
    [0.5, -0.45, 0.3],
    [-0.5, 0.45, 0.3],
  ];

  it("同じ平面の 3 点から移動と傾きを再現し、使わなかった点も重なる", () => {
    const got = fit(survey(three, real), pose([0, 1, 0], [0, 15, 0]), "free");
    got.rot.forEach((n, i) => expect(n).toBeCloseTo(real.rot[i]!, 5));
    for (const p of [...CASE, [0.1, -0.2, 0.05] as Vec3])
      near(placed(got, p), placed(real, p));
  });

  it("真上や真下を向けた物も再現する", () => {
    for (const x of [90, -90]) {
      const up = pose([1, 2, 3], [x, 25, 0]);
      const got = fit(survey(three, up), pose(), "free");
      for (const p of CASE) near(placed(got, p), placed(up, p));
    }
  });

  it("誤差のある 5 点では、測った点のどれより実物に近い所へまとまる", () => {
    const errors: Vec3[] = [
      [0.01, 0, 0],
      [0, -0.01, 0],
      [0, 0, 0.01],
      [-0.01, 0, 0],
      [0, 0.01, -0.01],
    ];
    const points = [...three, CASE[4]!, CASE[6]!];
    const pairs = survey(points, real, errors);
    const got = fit(pairs, pose(), "free");
    expect(got.rms).toBeLessThan(0.0125);
    for (const p of CASE)
      expect(gap(placed(got, p), placed(real, p))).toBeLessThan(0.02);
    // 求めた所から少し動かすと、ずれの二乗和は必ず増える。
    const cost = (at: Pose) =>
      pairs.reduce((sum, p) => sum + gap(placed(at, p.pos), p.at) ** 2, 0);
    for (let i = 0; i < 3; i++)
      for (const step of [0.002, -0.002]) {
        const move = (v: Vec3) =>
          v.map((n, k) => (k === i ? n + step : n)) as Vec3;
        expect(cost({ ...got, pos: move(got.pos) })).toBeGreaterThan(cost(got));
        expect(cost({ ...got, rot: move(got.rot) })).toBeGreaterThan(cost(got));
      }
  });

  it("一直線に並ぶ 3 点では向きを決めない", () => {
    const line: Vec3[] = [
      [-0.5, -0.45, 0.3],
      [0, -0.45, 0.3],
      [0.5, -0.44, 0.3],
    ];
    expect(align(survey(line, real), pose(), "free", CASE)).toEqual({
      ok: false,
      reason: "line",
    });
  });

  it("鏡に映した対応では、模型を裏返さずに取り違えを返す", () => {
    const four = [...three, [-0.5, -0.45, -0.3] as Vec3];
    const swapped = four.map((pos) => ({
      pos,
      at: placed(real, [-pos[0], pos[1], pos[2]]),
    }));
    expect(align(swapped, pose(), "free", CASE)).toMatchObject({
      ok: false,
      reason: "mirror",
    });
  });

  it("平らな 3 点の左右を取り違えると、ずれが 0 でも上下が逆になることを知らせる", () => {
    const floor: Vec3[] = [
      [-0.5, -0.45, -0.3],
      [0.5, -0.45, -0.3],
      [-0.5, -0.45, 0.3],
    ];
    const swapped = floor.map((pos) => ({
      pos,
      at: [-pos[0], 0, pos[2]] as Vec3,
    }));
    const got = fit(swapped, pose(), "free");
    expect(got.rms).toBeLessThan(1e-5);
    expect(got.tipped).toBe(true);
    expect(fit(survey(floor, pose()), pose(), "free").tipped).toBe(false);
  });
});

describe("置けないときと置き直し (#1132)", () => {
  it("点が足りなければ、あと何点かを返す", () => {
    const one: Pair[] = [{ pos: [0, 0, 0], at: [1, 0, 0] }];
    expect(align([], pose(), "fixed", CASE)).toMatchObject({ need: 1 });
    expect(align(one, pose(), "level", CASE)).toMatchObject({ need: 1 });
    expect(align(one, pose(), "free", CASE)).toMatchObject({ need: 2 });
  });

  it("今の位置と向きで測り直しても、値を 1 つも変えない", () => {
    const now = pose([1.2345678912, 0.45, 2], [10.123456789, 33.3333333, -4]);
    const points = [CASE[0]!, CASE[4]!, CASE[3]!];
    for (const turn of ["fixed", "level", "free"] as const) {
      const got = fit(survey(points, now), now, turn);
      expect(got.pos).toEqual(now.pos);
      expect(got.rot).toEqual(now.rot);
    }
  });
});
