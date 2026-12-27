// 測った角を順につないで、壁・箱・傾いた板の寸法と置き方を求める (ADR 1364)。長さは m。
import { anglesOf } from "./align";
import { along, cross, dot, FLAT, gap, SAME, scale, sub } from "./locate";
import type { SolidDef, Vec3 } from "./model";

/** 垂直な壁 (角を増やすと続きの壁になる)・床に置いた箱・傾いた長方形の板。 */
export type Form = "wall" | "box" | "plate";
/** 作れる最も少ない角の数と、使う最も多い角の数。 */
export const CORNERS: Record<Form, [need: number, most: number]> = {
  wall: [2, 32],
  box: [2, 3],
  plate: [3, 3],
};

export interface Sizes {
  /** 壁の下端の高さ。 */
  bottom?: number;
  /** 壁と箱の高さ。 */
  height?: number;
  /** 箱の奥行き。隣の角も測ったら、そちらから求める。 */
  depth?: number;
  /** 壁の両端を、測った所から先へ延ばす長さ。 */
  before?: number;
  after?: number;
  /** 最後の角と最初の角の間にも壁を作る。 */
  closed?: boolean;
  /** 壁と板では表の向き、箱では張り出す側を逆にする。 */
  flip?: boolean;
}
export type BuiltSolid = Pick<SolidDef, "params" | "pos"> & {
  kind: "plane" | "box";
  rot: Vec3;
};
export type Built =
  | {
      ok: true;
      solids: BuiltSolid[];
      /** 角ごとの、測った位置と形の角との離れ。垂直な壁は高さを別に決めるので、真上から見た離れ。 */
      misses: number[];
      /** 長さを見せる辺。 */
      edges: [Vec3, Vec3][];
      /** 光を受ける側。面の中心と、表へ向かう長さ 1 の向き。 */
      fronts: [Vec3, Vec3][];
    }
  | { ok: false; reason: "few"; need: number }
  | { ok: false; reason: "size"; missing: "height" | "depth" }
  /** 続く 2 つの角が (立てた形では真上から見て) 重なる。番号は corners の並び。 */
  | { ok: false; reason: "same"; ends: [number, number] }
  /** 3 つの角が一直線に並ぶ。 */
  | { ok: false; reason: "line" }
  /** 辺どうしが交わるか、折り返して重なる。番号はそれぞれの辺が始まる角。 */
  | { ok: false; reason: "cross"; edges: [number, number] };

const flat = ([x, , z]: Vec3): Vec3 => [x, 0, z];
const unit = (v: Vec3) => scale(v, 1 / Math.hypot(...v));
const middle = (a: Vec3, b: Vec3) => scale(along(a, b, 1), 0.5);
/** 計算の端数を、保存する寸法・位置・角度に残さない (0.001 mm と 100 万分の 1 度)。 */
const tidy = (n: number) => Math.round(n * 1e6) / 1e6 + 0;
const tidyAll = (v: Vec3) => v.map(tidy) as Vec3;

/** x・y・z は形の軸が向く、長さ 1 で直交する向き。 */
function put(
  kind: BuiltSolid["kind"],
  params: Record<string, number>,
  pos: Vec3,
  x: Vec3,
  y: Vec3,
  z: Vec3
): BuiltSolid {
  const angles = anglesOf([
    [x[0], y[0], z[0]],
    [x[1], y[1], z[1]],
    [x[2], y[2], z[2]],
  ]);
  return {
    kind,
    params: Object.fromEntries(
      Object.entries(params).map(([k, n]) => [k, tidy(n)])
    ),
    pos: tidyAll(pos),
    rot: tidyAll(scale(angles, 180 / Math.PI)),
  };
}

type Edge = [Vec3, Vec3];
/** 真上から見て、点がどちら側にどれだけ離れているか。 */
const side = ([a, b]: Edge, p: Vec3) => {
  const u = unit(sub(b, a));
  const v = sub(p, a);
  return u[0] * v[2] - u[2] * v[0];
};
const inside = ([a, b]: Edge, p: Vec3) => {
  const t = dot(sub(p, a), unit(sub(b, a)));
  return t > SAME && t < gap(a, b) - SAME;
};
/** 真上から見て、2 本の辺が交わるか重なる。1 cm 未満の触れ合いは、測ったずれとみなす。 */
function crosses(p: Edge, q: Edge) {
  const [a, b] = q.map((end) => side(p, end)) as [number, number];
  const [c, d] = p.map((end) => side(q, end)) as [number, number];
  const near = (n: number) => Math.abs(n) < SAME;
  if (near(a) && near(b))
    return (
      q.some((end) => inside(p, end)) ||
      p.some((end) => inside(q, end)) ||
      gap(middle(...p), middle(...q)) < SAME
    );
  return a * b < 0 && c * d < 0 && ![a, b, c, d].some(near);
}

function walls(corners: Vec3[], sizes: Sizes): Built {
  const { bottom = 0, height, before = 0, after = 0, flip = false } = sizes;
  const closed = !!sizes.closed && corners.length > 2;
  const count = closed ? corners.length : corners.length - 1;
  const next = (i: number) => (i + 1) % corners.length;
  const plan = corners.map(flat);
  const path: Edge[] = [];
  for (let i = 0; i < count; i++) {
    const [a, b] = [plan[i]!, plan[next(i)]!];
    if (gap(a, b) < SAME)
      return { ok: false, reason: "same", ends: [i, next(i)] };
    path.push([a, b]);
  }
  if (!closed) {
    const first = path[0]!;
    first[0] = along(first[0], unit(sub(first[1], first[0])), -before);
    const last = path[count - 1]!;
    last[1] = along(last[1], unit(sub(last[1], last[0])), after);
  }
  for (let i = 0; i < count; i++)
    for (let k = 0; k < i; k++)
      if (crosses(path[k]!, path[i]!))
        return { ok: false, reason: "cross", edges: [k, i] };
  if (height === undefined)
    return { ok: false, reason: "size", missing: "height" };
  const solids: BuiltSolid[] = [];
  const edges: Edge[] = [];
  const fronts: Edge[] = [];
  const up: Vec3 = [0, 1, 0];
  for (const [a, b] of path) {
    const x = scale(unit(sub(b, a)), flip ? -1 : 1);
    const z = cross(x, up);
    const pos = along(middle(a, b), up, bottom + height / 2);
    solids.push(put("plane", { w: gap(a, b), h: height }, pos, x, up, z));
    edges.push([along(a, up, bottom), along(b, up, bottom)]);
    fronts.push([pos, z]);
  }
  return { ok: true, solids, misses: corners.map(() => 0), edges, fronts };
}

function box([p, q, r]: Vec3[], sizes: Sizes): Built {
  const [a, b] = [flat(p!), flat(q!)];
  if (gap(a, b) < SAME) return { ok: false, reason: "same", ends: [0, 1] };
  const u = unit(sub(b, a));
  const up: Vec3 = [0, 1, 0];
  const across = cross(u, up);
  const measured = r && dot(sub(flat(r), b), across);
  if (r && gap(flat(r), b) < SAME)
    return { ok: false, reason: "same", ends: [1, 2] };
  if (
    measured !== undefined &&
    Math.abs(measured) < Math.max(SAME, gap(a, b) * FLAT)
  )
    return { ok: false, reason: "line" };
  const reach = measured ?? sizes.depth;
  if (reach === undefined)
    return { ok: false, reason: "size", missing: "depth" };
  if (sizes.height === undefined)
    return { ok: false, reason: "size", missing: "height" };
  // 手前の面を、最初に測った辺に置く。
  const sign = measured === undefined ? (sizes.flip ? 1 : -1) : 1;
  const out = scale(across, Math.sign(reach) * sign);
  const depth = Math.abs(reach);
  const heights = [p!, q!, ...(r ? [r] : [])].map((v) => v[1]);
  const floor = heights.reduce((sum, n) => sum + n, 0) / heights.length;
  const at = (v: Vec3) => along(v, up, floor);
  const ends = [at(a), at(b), at(along(b, out, depth))];
  const z = scale(out, -1);
  const pos = along(
    along(middle(ends[0]!, ends[1]!), out, depth / 2),
    up,
    sizes.height / 2
  );
  const w = gap(a, b);
  return {
    ok: true,
    solids: [
      put("box", { w, h: sizes.height, d: depth }, pos, cross(up, z), up, z),
    ],
    misses: [p!, q!, ...(r ? [r] : [])].map((v, i) => gap(v, ends[i]!)),
    edges: [
      [ends[0]!, ends[1]!],
      [ends[1]!, ends[2]!],
      [ends[0]!, along(ends[0]!, up, sizes.height)],
    ],
    fronts: [],
  };
}

function plate([p, q, r]: Vec3[], { flip = false }: Sizes): Built {
  const w = gap(p!, q!);
  if (w < SAME) return { ok: false, reason: "same", ends: [0, 1] };
  if (gap(q!, r!) < SAME) return { ok: false, reason: "same", ends: [1, 2] };
  const u = unit(sub(q!, p!));
  const v = sub(r!, q!);
  // 最初の辺はそのまま使い、隣の辺を直角に起こす。
  const right = along(v, u, -dot(v, u));
  const h = Math.hypot(...right);
  if (h < Math.max(SAME, Math.max(w, gap(q!, r!)) * FLAT))
    return { ok: false, reason: "line" };
  const n = unit(right);
  const end = along(q!, n, h);
  // 作品の上下がそろうよう、立っているほうの辺を縦にして、上を向ける。
  const tall = Math.abs(u[1]) > Math.abs(n[1]) + 1e-9;
  const [side, sideLength, other] = tall ? [u, w, h] : [n, h, w];
  const y = scale(side, side[1] < 0 ? -1 : 1);
  const z = scale(cross(u, n), flip ? -1 : 1);
  const pos = middle(p!, end);
  return {
    ok: true,
    solids: [put("plane", { w: other, h: sideLength }, pos, cross(y, z), y, z)],
    misses: [0, 0, gap(r!, end)],
    edges: [
      [p!, q!],
      [q!, end],
    ],
    fronts: [[pos, z]],
  };
}

/** 測った角から形を作る。角の数が足りないか、形にならなければ理由を返す。 */
export function build(form: Form, corners: Vec3[], sizes: Sizes): Built {
  const [need, most] = CORNERS[form];
  if (corners.length < need)
    return { ok: false, reason: "few", need: need - corners.length };
  const used = corners.slice(0, most);
  return { wall: walls, box, plate }[form](used, sizes);
}
