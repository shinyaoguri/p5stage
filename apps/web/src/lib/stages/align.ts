// 物の上の採寸点と、実物で測った位置を重ねる移動と回転を求める (ADR 1132)。
// 長さは m、角度はラジアン。寸法と倍率は変えず、鏡像にもしない。
import {
  along,
  dot,
  FLAT,
  gap,
  LIMIT,
  SAME,
  STEP,
  sub,
  widest,
} from "./locate";
import type { Vec3 } from "./model";

/** 向きを固定する / 縦の軸だけで回す / どの向きにも回す。 */
export type Turn = "fixed" | "level" | "free";
/** 位置と向きが決まる、最も少ない採寸点の数。 */
export const NEED: Record<Turn, number> = { fixed: 1, level: 2, free: 3 };

export interface Pair {
  /** 物の座標での採寸点。物を動かしても回しても同じ所を指す。 */
  pos: Vec3;
  /** 実物の同じ点を測った、ステージの座標。 */
  at: Vec3;
  /** at の誤差の目安。距離から求めた位置では locate が出す。 */
  spread?: number;
}
export interface Pose {
  pos: Vec3;
  /** Y・X・Z の順に回す角。SolidDef の rot と同じ軸で、単位だけが違う。 */
  rot: Vec3;
}
export interface Fit extends Pose {
  /** 採寸点ごとの、置いた後の模型と実測の離れ。pairs と同じ並び。 */
  misses: number[];
  rms: number;
  /** 採寸の誤差で、物の端が動く量の目安。採寸点が近いほど大きい。 */
  spread: number;
  /**
   * 今の上下が逆になるか。同じ平面の採寸点では、左右を取り違えても裏返せばぴったり合うので、
   * ずれには表れない。
   */
  tipped: boolean;
}
export type Aligned =
  | { ok: true; fit: Fit }
  | { ok: false; reason: "few"; need: number }
  /** 採寸点が一直線に並ぶか、縦の軸で回すときに真上から見て重なる。 */
  | { ok: false; reason: "line" }
  /** この回し方では合わないが、turn なら合う。 */
  | { ok: false; reason: "turn"; turn: Turn; misses: number[] }
  /** 模型を鏡に映すと合う。採寸点の対応を取り違えている。 */
  | { ok: false; reason: "mirror"; misses: number[] }
  /** 採寸点どうしの距離が模型と違う。ends は最も違う 2 点の番号。 */
  | {
      ok: false;
      reason: "size";
      misses: number[];
      ends: [number, number];
      model: number;
      measured: number;
    };

export type Rows = [Vec3, Vec3, Vec3];
export const mul = (m: Rows, v: Vec3): Vec3 => [
  dot(m[0], v),
  dot(m[1], v),
  dot(m[2], v),
];
const add = (a: Vec3, b: Vec3) => along(a, b, 1);
const mean = (points: Vec3[]): Vec3 => {
  const sum = points.reduce(add, [0, 0, 0]);
  return sum.map((n) => n / points.length) as Vec3;
};

export function rowsOf([x, y, z]: Vec3): Rows {
  const [a, b] = [Math.cos(x), Math.sin(x)];
  const [c, d] = [Math.cos(y), Math.sin(y)];
  const [e, f] = [Math.cos(z), Math.sin(z)];
  return [
    [c * e + d * b * f, d * b * e - c * f, a * d],
    [a * f, a * e, -b],
    [c * b * f - d * e, d * f + c * b * e, a * c],
  ];
}
export function anglesOf(m: Rows): Vec3 {
  const x = Math.asin(Math.min(1, Math.max(-1, -m[1][2])));
  // 真上か真下を向くと Y と Z の軸が重なる。Z を 0 にして 1 つに決める。
  if (Math.abs(m[1][2]) > 0.9999999)
    return [x, Math.atan2(-m[2][0], m[0][0]), 0];
  return [x, Math.atan2(m[0][2], m[2][2]), Math.atan2(m[1][0], m[1][1])];
}

/** 対称な 4 × 4 の行列の、最も大きい固有値の固有ベクトル (ヤコビ法)。 */
function principal(m: number[][]) {
  const n = 4;
  const v = m.map((_, i) => m.map((_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 50; sweep++) {
    let changed = false;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const off = m[p]![q]!;
        const size = Math.abs(m[p]![p]!) + Math.abs(m[q]![q]!);
        if (Math.abs(off) <= size * 1e-16) continue;
        changed = true;
        const ratio = (m[q]![q]! - m[p]![p]!) / (2 * off);
        const t =
          (ratio < 0 ? -1 : 1) / (Math.abs(ratio) + Math.hypot(ratio, 1));
        const c = 1 / Math.hypot(t, 1);
        const s = t * c;
        const spin = (row: number[]) => {
          const [a, b] = [row[p]!, row[q]!];
          row[p] = c * a - s * b;
          row[q] = s * a + c * b;
        };
        m.forEach(spin);
        for (let k = 0; k < n; k++) {
          const [a, b] = [m[p]![k]!, m[q]![k]!];
          m[p]![k] = c * a - s * b;
          m[q]![k] = s * a + c * b;
        }
        v.forEach(spin);
      }
    if (!changed) break;
  }
  let best = 0;
  for (let i = 1; i < n; i++) if (m[i]![i]! > m[best]![best]!) best = i;
  return v.map((row) => row[best]!);
}

/** from を to に最もよく重ねる回転。どちらも重心を原点にした座標で渡す。 */
export function rotation(from: Vec3[], to: Vec3[], turn: Turn): Rows {
  /** from の k 成分と to の l 成分の積の和。 */
  const s = (k: number, l: number) =>
    from.reduce((sum, v, i) => sum + v[k]! * to[i]![l]!, 0);
  if (turn === "fixed") return rowsOf([0, 0, 0]);
  if (turn === "level")
    return rowsOf([0, Math.atan2(s(2, 0) - s(0, 2), s(0, 0) + s(2, 2)), 0]);
  // Horn の方法。四元数で求めるので、同じ平面の点でも鏡像にならない。
  const [xx, yy, zz] = [s(0, 0), s(1, 1), s(2, 2)];
  const [a, b, c] = [s(1, 2) - s(2, 1), s(2, 0) - s(0, 2), s(0, 1) - s(1, 0)];
  const [d, e, f] = [s(0, 1) + s(1, 0), s(2, 0) + s(0, 2), s(1, 2) + s(2, 1)];
  const [w, x, y, z] = principal([
    [xx + yy + zz, a, b, c],
    [a, xx - yy - zz, d, e],
    [b, d, yy - xx - zz, f],
    [c, e, f, zz - xx - yy],
  ]) as [number, number, number, number];
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}

/** 物の座標の点が、置いた後に来るステージの座標。 */
export const placed = (pose: Pose, p: Vec3) =>
  add(mul(rowsOf(pose.rot), p), pose.pos);
const missesAt = (pose: Pose, pairs: Pair[]) =>
  pairs.map((p) => gap(placed(pose, p.pos), p.at));
/**
 * 採寸点 1 つあたりの誤差の見積もり。位置と向きを決めるのに使った分を除いて割り戻す。
 * 余りが少ないほど、大きな測り違いも小さなずれに薄まる (ADR 1130 決定 3 と同じ考え)。
 */
function errorOf(misses: number[], turn: Turn) {
  const used = { fixed: 3, level: 4, free: 6 }[turn];
  const spare = Math.max(1, 3 * misses.length - used);
  return Math.hypot(...misses) * Math.sqrt(3 / spare);
}

/** ずれの二乗和が最も小さくなる位置と向き。now は今の向きで、そこから回す。 */
function solve(pairs: Pair[], now: Vec3, turn: Turn) {
  const rows = rowsOf(now);
  const middle = mean(pairs.map((p) => p.pos));
  const at = mean(pairs.map((p) => p.at));
  const by = rotation(
    pairs.map((p) => mul(rows, sub(p.pos, middle))),
    pairs.map((p) => sub(p.at, at)),
    turn
  );
  let rot = now;
  if (turn === "level")
    rot = [now[0], now[1] + Math.atan2(by[0][2], by[0][0]), now[2]];
  if (turn === "free") {
    const columns = [0, 1, 2].map((k) =>
      mul(by, rows.map((row) => row[k]!) as Vec3)
    );
    rot = anglesOf(
      [0, 1, 2].map((k) => columns.map((column) => column[k]!)) as Rows
    );
  }
  return {
    pose: { rot, pos: sub(at, mul(rowsOf(rot), middle)) },
    /** 上を向いていた軸が、どれだけ上に残るか。 */
    up: by[1][1],
  };
}

/** 決めるのに足りる広がりがあるか。水平に回すときは、真上から見た広がりだけが効く。 */
function wide(points: Vec3[], turn: Turn) {
  const { length, off } = widest(points.map((pos) => ({ pos })));
  if (turn === "fixed") return true;
  if (turn === "free") return length >= SAME && off >= length * FLAT;
  const flat = widest(points.map(([x, , z]) => ({ pos: [x, 0, z] as Vec3 })));
  return flat.length >= Math.max(SAME, length * FLAT);
}

/** 採寸点を 1 つずつ動かして解き直し、物の端がどれだけ動くかを見る。 */
function spreadOf(
  pairs: Pair[],
  now: Vec3,
  turn: Turn,
  reach: Vec3[],
  error: number
) {
  const ends = (list: Pair[]) => {
    const { pose } = solve(list, now, turn);
    return reach.map((p) => placed(pose, p));
  };
  const base = ends(pairs);
  const squares = reach.map(() => 0);
  pairs.forEach((pair, i) => {
    const step = Math.max(STEP, error, pair.spread ?? 0) / Math.sqrt(3);
    for (let axis = 0; axis < 3; axis++) {
      const worst = reach.map(() => 0);
      for (const move of [step, -step]) {
        const at = pair.at.map((n, k) => (k === axis ? n + move : n)) as Vec3;
        ends(pairs.map((p, k) => (k === i ? { ...pair, at } : p))).forEach(
          (end, k) => (worst[k] = Math.max(worst[k]!, gap(end, base[k]!)))
        );
      }
      worst.forEach((n, k) => (squares[k]! += n * n));
    }
  });
  return Math.sqrt(Math.max(0, ...squares));
}

/** 最も長さの違う 2 点。 */
function mismatch(pairs: Pair[]) {
  let found = { ends: [0, 0] as [number, number], model: 0, measured: 0 };
  pairs.forEach((p, i) =>
    pairs.slice(0, i).forEach((q, k) => {
      const model = gap(p.pos, q.pos);
      const measured = gap(p.at, q.at);
      if (Math.abs(measured - model) > Math.abs(found.measured - found.model))
        found = { ends: [k, i], model, measured };
    })
  );
  return found;
}

/** 計算の端数で、同じ所に置き直しただけの模型を別の版にしない。 */
function tidy(next: Vec3, now: Vec3, unit: number) {
  return next.map((n, i) => {
    const rounded = (Math.round((n / unit) * 1e6) / 1e6) * unit;
    return Math.abs(rounded - now[i]!) < unit * 2e-6 ? now[i]! : rounded;
  }) as Vec3;
}
const DEGREE = Math.PI / 180;

/** reach は物の外形の角 (物の座標)。採寸の誤差がそこでどれだけ開くかを見る。 */
export function align(
  pairs: Pair[],
  now: Pose,
  turn: Turn,
  reach: Vec3[]
): Aligned {
  const need = NEED[turn] - pairs.length;
  if (need > 0) return { ok: false, reason: "few", need };
  const rows = rowsOf(now.rot);
  if (
    !wide(
      pairs.map((p) => mul(rows, p.pos)),
      turn
    )
  )
    return { ok: false, reason: "line" };
  const errorWith = (list: Pair[], way: Turn) =>
    errorOf(missesAt(solve(list, now.rot, way).pose, list), way);
  const { pose, up } = solve(pairs, now.rot, turn);
  const misses = missesAt(pose, pairs);
  const error = errorOf(misses, turn);
  if (error > LIMIT) {
    const others: Record<Turn, Turn[]> = {
      fixed: ["level", "free"],
      level: ["free"],
      free: [],
    };
    for (const way of others[turn])
      if (errorWith(pairs, way) <= LIMIT)
        return { ok: false, reason: "turn", turn: way, misses };
    const flipped = pairs.map((p) => ({
      ...p,
      pos: [-p.pos[0], p.pos[1], p.pos[2]] as Vec3,
    }));
    if (errorWith(flipped, "free") <= LIMIT)
      return { ok: false, reason: "mirror", misses };
    return { ok: false, reason: "size", misses, ...mismatch(pairs) };
  }
  // 実測の側だけが重なっていても、向きは決まらない。
  if (
    !wide(
      pairs.map((p) => p.at),
      turn
    )
  )
    return { ok: false, reason: "line" };
  const wrapped = pose.rot.map(
    (n) => n - 2 * Math.PI * Math.round(n / (2 * Math.PI))
  ) as Vec3;
  const rot = turn === "fixed" ? now.rot : tidy(wrapped, now.rot, DEGREE);
  const middle = mean(pairs.map((p) => p.pos));
  const pos = tidy(
    sub(mean(pairs.map((p) => p.at)), mul(rowsOf(rot), middle)),
    now.pos,
    1
  );
  const left = missesAt({ pos, rot }, pairs);
  return {
    ok: true,
    fit: {
      pos,
      rot,
      misses: left,
      rms: Math.hypot(...left) / Math.sqrt(left.length),
      spread: spreadOf(pairs, now.rot, turn, reach, error),
      tipped: up < 0,
    },
  };
}
