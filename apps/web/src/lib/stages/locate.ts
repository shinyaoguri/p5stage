// 基準点から測った直線距離で位置を求める (ADR 1130)。長さはすべて m。
import type { Vec3 } from "./model";

export interface Anchor {
  pos: Vec3;
  distance: number;
}
export interface Candidate {
  pos: Vec3;
  /**
   * 距離ごとの「計算 − 採寸」。anchors と同じ並び。1 本の測り違いは全部の距離に散るので、
   * 最も大きい距離が間違っているとは限らない。
   */
  misses: number[];
  /** 採寸のずれから見込む、位置の誤差の目安。 */
  spread: number;
}
export type Located =
  | { ok: true; candidates: Candidate[] }
  | { ok: false; reason: "few"; need: number }
  /** 点が一直線に並ぶか、高さを固定したときに真上から見て重なる。 */
  | { ok: false; reason: "line" }
  /** どの位置でも距離がそろわない。misses は最もましな位置でのずれ。 */
  | { ok: false; reason: "mismatch"; misses: number[] };

/** 巻尺を人が当てて測ったときに見込む、距離 1 本のずれ。 */
export const STEP = 0.005;
/** 採寸のずれの見積もりがこれを超える位置は候補にしない。位置の誤差を知らせる境目も同じ。 */
export const LIMIT = 0.05;
/** 最も離れた 2 点の間隔に対して、線からの離れがこの割合に満たなければ一直線とみなす。 */
export const FLAT = 0.02;
/** これより近い 2 点は、同じ点として扱う。 */
export const SAME = 0.01;

export const sub = (a: Vec3, b: Vec3): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
export const dot = (a: Vec3, b: Vec3) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const along = (p: Vec3, v: Vec3, k: number): Vec3 => [
  p[0] + v[0] * k,
  p[1] + v[1] * k,
  p[2] + v[2] * k,
];
export const scale = (v: Vec3, k: number): Vec3 => [
  v[0] * k,
  v[1] * k,
  v[2] * k,
];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const gap = (a: Vec3, b: Vec3) => Math.hypot(...sub(a, b));
const missesAt = (pos: Vec3, anchors: Anchor[]) =>
  anchors.map((a) => gap(pos, a.pos) - a.distance);
const cost = (pos: Vec3, anchors: Anchor[]) =>
  missesAt(pos, anchors).reduce((sum, m) => sum + m * m, 0);

/** 最も離れた 2 点と、その線から最も離れた点。 */
export function widest<T extends { pos: Vec3 }>(anchors: T[]) {
  let a = anchors[0]!,
    b = a,
    c = a,
    length = 0,
    off = 0;
  for (const p of anchors)
    for (const q of anchors) {
      const d = gap(p.pos, q.pos);
      if (d > length) [a, b, length] = [p, q, d];
    }
  if (length < SAME) return { a, b, c, length, off, x: [0, 0, 0] as Vec3 };
  const x = scale(sub(b.pos, a.pos), 1 / length);
  for (const p of anchors) {
    const v = sub(p.pos, a.pos);
    const d = Math.hypot(...along(v, x, -dot(v, x)));
    if (d > off) [c, off] = [p, d];
  }
  return { a, b, c, length, off, x };
}

/** 2 点からの距離が等しい所の、a から b への向きの位置。 */
const foot = (ra2: number, rb2: number, length: number) =>
  (ra2 - rb2 + length * length) / (2 * length);

/** 測った点の並ぶ線 (高さが分かるとき) か面の、両側に 1 つずつ置いた初期位置。 */
function starts(anchors: Anchor[], height?: number): Vec3[] | null {
  // 線や面のちょうど上から始めると、どちら側へも動けない。
  const side = (square: number, length: number) =>
    Math.max(Math.sqrt(Math.max(0, square)), length * 0.01);
  if (height !== undefined) {
    // 高さの差を引いて、真上から見た距離に直す。
    const flat = anchors.map(({ pos, distance }) => ({
      pos: [pos[0], height, pos[2]] as Vec3,
      distance: Math.sqrt(Math.max(0, distance ** 2 - (height - pos[1]) ** 2)),
    }));
    // どの距離も使い、偏りの小さい組から解き始める。
    const { a, b, length, x } = widest(flat);
    if (length < SAME) return null;
    const u = foot(a.distance ** 2, b.distance ** 2, length);
    const v = side(a.distance ** 2 - u ** 2, length);
    const y = cross([0, 1, 0], x);
    return [v, -v].map((k) => along(along(a.pos, x, u), y, k));
  }
  const { a, b, c, length, off, x } = widest(anchors);
  if (length < SAME || off < length * FLAT) return null;
  const v = sub(c.pos, a.pos);
  const cx = dot(v, x);
  const y = scale(along(v, x, -cx), 1 / off);
  const ra2 = a.distance ** 2;
  const px = foot(ra2, b.distance ** 2, length);
  const py =
    (ra2 - c.distance ** 2 + cx ** 2 + off ** 2 - 2 * cx * px) / off / 2;
  const h = side(ra2 - px ** 2 - py ** 2, length);
  const base = along(along(a.pos, x, px), y, py);
  return [h, -h].map((k) => along(base, cross(x, y), k));
}

/** 対称な 3 × 3 の連立一次方程式。解けなければ null。 */
function solve(m: Vec3[], v: Vec3): Vec3 | null {
  const [a, b, c] = m as [Vec3, Vec3, Vec3];
  const det = dot(a, cross(b, c));
  if (!(Math.abs(det) > 1e-18)) return null;
  // 対称なので、行の外積がそのまま逆行列の列になる。
  return scale(
    along(
      along(scale(cross(b, c), v[0]), cross(c, a), v[1]),
      cross(a, b),
      v[2]
    ),
    1 / det
  );
}

/** すべての距離のずれの二乗和が最も小さくなる所まで詰める (減衰を付けたニュートン法)。 */
function refine(start: Vec3, anchors: Anchor[], fixed: boolean) {
  let pos = start;
  let best = cost(pos, anchors);
  let damping = 1e-3;
  for (let i = 0; i < 200; i++) {
    const slope: Vec3 = [0, 0, 0];
    const curve: Vec3[] = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (const { pos: p, distance } of anchors) {
      const v = sub(pos, p);
      const length = Math.max(Math.hypot(...v), 1e-9);
      const u = scale(v, 1 / length);
      const miss = length - distance;
      for (let r = 0; r < 3; r++) {
        slope[r]! += miss * u[r]!;
        for (let c = 0; c < 3; c++)
          curve[r]![c]! +=
            u[r]! * u[c]! +
            (miss / length) * ((r === c ? 1 : 0) - u[r]! * u[c]!);
      }
    }
    // 高さを固定するときは、縦の成分を式から外す。
    if (fixed) {
      slope[1] = 0;
      for (let k = 0; k < 3; k++) curve[1]![k] = curve[k]![1] = 0;
      curve[1]![1] = 1;
    }
    const damped = curve.map(
      (row, r) => row.map((n, c) => n + (r === c ? damping : 0)) as Vec3
    );
    const move = solve(damped, scale(slope, -1));
    const next = move && along(pos, move, 1);
    const value = next ? cost(next, anchors) : Infinity;
    if (next && value <= best) {
      const moved = gap(next, pos);
      pos = next;
      best = value;
      damping /= 10;
      if (moved < 1e-9) break;
    } else {
      damping *= 10;
      if (damping > 1e9) break;
    }
  }
  return pos;
}

/** ずれの小さい順。両側から同じ所に着いたら 1 つにまとめる。 */
function fits(anchors: Anchor[], height?: number): Vec3[] | null {
  const from = starts(anchors, height);
  if (!from) return null;
  const [p, q] = from.map((s) => refine(s, anchors, height !== undefined)) as [
    Vec3,
    Vec3,
  ];
  if (gap(p, q) < 0.001) return [p];
  return cost(p, anchors) <= cost(q, anchors) ? [p, q] : [q, p];
}

/**
 * 距離 1 本あたりのずれの見積もり。位置を決めるのに要る分を超えた距離の数で割る。余りが少ないほど、
 * 大きな測り違いも小さなずれにしか見えない (4 点なら 50 cm の間違いが 4 cm 台に薄まる)。
 */
function errorOf(misses: number[], height?: number) {
  const spare = misses.length - (height === undefined ? 3 : 2);
  return Math.hypot(...misses) / Math.sqrt(Math.max(1, spare));
}

/** 距離を 1 本ずつ動かして解き直す。線や面に近い所の動きは、比例計算では出せない。 */
function spreadOf(
  pos: Vec3,
  anchors: Anchor[],
  error: number,
  height?: number
) {
  let square = 0;
  anchors.forEach((_, i) => {
    let worst = 0;
    for (const step of [error, -error]) {
      const moved = anchors.map((a, k) =>
        k === i ? { ...a, distance: Math.max(0, a.distance + step) } : a
      );
      const near = Math.min(
        ...fits(moved, height)!.map((other) => gap(other, pos))
      );
      worst = Math.max(worst, near);
    }
    square += worst ** 2;
  });
  return Math.sqrt(square);
}

/**
 * height は求める点の床からの高さ。分かれば 2 点、分からなければ 3 点の距離が要る。
 * 線や面のどちら側かが距離だけで決まらないときは、両方を候補にする。
 */
export function locate(anchors: Anchor[], height?: number): Located {
  const need = (height === undefined ? 3 : 2) - anchors.length;
  if (need > 0) return { ok: false, reason: "few", need };
  const found = fits(anchors, height);
  if (!found) return { ok: false, reason: "line" };
  const candidates = found.flatMap((pos) => {
    const misses = missesAt(pos, anchors);
    const error = errorOf(misses, height);
    if (error > LIMIT) return [];
    const spread = spreadOf(pos, anchors, Math.max(STEP, error), height);
    return [{ pos, misses, spread }];
  });
  return candidates.length
    ? { ok: true, candidates }
    : { ok: false, reason: "mismatch", misses: missesAt(found[0]!, anchors) };
}

/** a から b を向いて、p が前に何 m、左に何 m か。真上から見て重なる 2 点では向きが無い。 */
export function offsets(a: Vec3, b: Vec3, p: Vec3) {
  const [dx, , dz] = sub(b, a);
  const length = Math.hypot(dx, dz);
  if (length < SAME) return null;
  const [px, , pz] = sub(p, a);
  return {
    ahead: (px * dx + pz * dz) / length,
    left: (px * dz - pz * dx) / length,
  };
}
