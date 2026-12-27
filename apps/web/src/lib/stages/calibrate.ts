// 模型の点と、実物の同じ所を照らした出力の画素の組から、プロジェクタの位置・向き・レンズを求める (ADR 1122)。
// 位置は m、角度はラジアン、出力は左上を原点とする px。
import { anglesOf, mul, rotation, rowsOf, type Pose, type Rows } from "./align";
import { along, FLAT, gap, sub, widest, cross, dot, scale } from "./locate";
import type { Vec3 } from "./model";

export interface Lens {
  /** 投射比。画面の幅に対する、投射距離の比。 */
  throwRatio: number;
  /** 縦シフト。画面の高さに対する割合。 */
  shiftV: number;
}
export interface Optics extends Pose, Lens {
  width: number;
  height: number;
}
export type Pixel = [number, number];
export interface Match {
  /** 模型の点 (ステージの座標)。 */
  at: Vec3;
  /** 実物の同じ所を照らした、出力の画素。 */
  px: Pixel;
}
export interface Calibration extends Pose, Lens {
  /** 点ごとの、求めた設定で映る位置と合わせた画素との離れ (px)。matches と同じ並び。 */
  misses: number[];
  rms: number;
  /**
   * 合わせる誤差と採寸の誤差で、reach の点の映る位置が動く量の目安 (px)。
   * 合わせた点のずれが小さくても、点の並びが偏ると大きくなる。
   */
  spread: number;
  /** 除くとほかの点がよくそろう点。測り違いか、角の取り違えが疑わしい。 */
  suspect: number | null;
}
export type Calibrated =
  | { ok: true; fit: Calibration }
  | { ok: false; reason: "few"; need: number }
  /** 点が一直線に並ぶ。 */
  | { ok: false; reason: "line" }
  /** レンズも求めるのに、点が 1 枚の平面に偏る。 */
  | { ok: false; reason: "flat" }
  /** 映る位置の近い、別の置き方がある。 */
  | { ok: false; reason: "twofold" }
  /** どの置き方でも画素がそろわない。 */
  | {
      ok: false;
      reason: "mismatch";
      misses: number[];
      suspect: number | null;
    };

/** レンズの値が分かるときと、一緒に求めるときに要る点の数。 */
export const MATCHES = { known: 4, unknown: 6 };
/** 光の十字を目で合わせる誤差 (px) と、模型と実物の寸法の差 (m)。どちらも仮の値。 */
const AIM = 1;
const MEASURE = 0.005;
/** 画面の幅に対して、ずれの見積もりがこれを超えたら合わなかったとみなす。 */
const MISMATCH = 0.02;
const RATIO = [0.2, 100] as const;

const flip = (m: Rows): Rows =>
  [0, 1, 2].map((k) => m.map((row) => row[k]!)) as Rows;

export interface State {
  pos: Vec3;
  /** レンズの座標からステージの座標への回転。 */
  rows: Rows;
  /** 投射比の対数。負にならず、桁の違う値も同じ歩幅で探せる。 */
  zoom: number;
  shiftV: number;
}
export type Size = Pick<Optics, "width" | "height">;

/** レンズの前後の距離と、映る画素。後ろの点は距離が 0 以下になる。 */
export function seen(s: State, { width, height }: Size, at: Vec3) {
  const [x, y, z] = mul(flip(s.rows), sub(at, s.pos));
  const focal = Math.exp(s.zoom) * width;
  return {
    depth: -z,
    px: [
      width / 2 - (focal * x) / z,
      height / 2 + (focal * y) / z + s.shiftV * height,
    ] as Pixel,
  };
}
export const stateOf = (o: Pose & Lens): State => ({
  pos: o.pos,
  rows: rowsOf(o.rot),
  zoom: Math.log(o.throwRatio),
  shiftV: o.shiftV,
});
/** その設定で点が映る画素。レンズより後ろの点は null。 */
export function project(o: Optics, at: Vec3): Pixel | null {
  const { depth, px } = seen(stateOf(o), o, at);
  return depth > 0 ? px : null;
}

/** 位置・向き・レンズを、変数ごとに少し動かす。 */
export function moved(s: State, d: number[]): State {
  const turn = rowsOf([d[3]!, d[4]!, d[5]!]);
  return {
    pos: along(s.pos, [d[0]!, d[1]!, d[2]!], 1),
    rows: s.rows.map((row) => mul(flip(turn), row)) as Rows,
    zoom: s.zoom + (d[6] ?? 0),
    shiftV: s.shiftV + (d[7] ?? 0),
  };
}
/** 点ごとの縦横のずれ。レンズの後ろへ回った点は、使えない置き方として null。 */
function errors(s: State, size: Size, matches: Match[]) {
  const out: number[] = [];
  for (const { at, px } of matches) {
    const p = seen(s, size, at);
    if (p.depth < 0.01) return null;
    out.push(p.px[0] - px[0], p.px[1] - px[1]);
  }
  return out;
}
export const energy = (list: number[] | null) =>
  list ? list.reduce((sum, n) => sum + n * n, 0) : Infinity;

/** 変数を 1 つずつ動かしたときの、画素の動き。 */
export function slopes(count: number, look: (d: number[]) => number[] | null) {
  const step = 1e-5;
  return Array.from({ length: count }, (_, k) => {
    const d = (n: number) =>
      Array.from({ length: count }, (_, i) => (i === k ? n : 0));
    const [a, b] = [look(d(step)), look(d(-step))];
    return a && b ? a.map((n, i) => (n - b[i]!) / (2 * step)) : null;
  });
}
/** 連立一次方程式を、軸を選びながら掃き出す。解けなければ null。 */
export function solve(m: number[][], v: number[][]) {
  const n = m.length;
  const a = m.map((row, i) => [...row, ...v[i]!]);
  for (let k = 0; k < n; k++) {
    let best = k;
    for (let i = k + 1; i < n; i++)
      if (Math.abs(a[i]![k]!) > Math.abs(a[best]![k]!)) best = i;
    [a[k], a[best]] = [a[best]!, a[k]!];
    const pivot = a[k]![k]!;
    if (!(Math.abs(pivot) > 1e-12)) return null;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const by = a[i]![k]! / pivot;
      for (let j = k; j < a[i]!.length; j++) a[i]![j]! -= by * a[k]![j]!;
    }
  }
  return a.map((row, i) => row.slice(n).map((x) => x / row[i]!));
}
export const product = (a: number[], b: number[]) =>
  a.reduce((sum, n, i) => sum + n * b[i]!, 0);

/** 減衰付きの最小二乗。画素のずれの二乗和が減らなくなるまで動かす。 */
function settle(
  from: State,
  size: Size,
  matches: Match[],
  count: number,
  most = 80
) {
  let state = from;
  let now = errors(state, size, matches);
  let damping = 1e-2;
  for (let turn = 0; now && turn < most; turn++) {
    const base = state;
    const rows = slopes(count, (d) => errors(moved(base, d), size, matches));
    if (rows.some((row) => !row)) break;
    const normal = rows.map((a) => rows.map((b) => product(a!, b!)));
    const pull = rows.map((row) => [-product(row!, now!)]);
    let better = false;
    for (let attempt = 0; attempt < 10 && !better; attempt++) {
      const damped = normal.map((row, i) =>
        row.map((n, k) => (i === k ? n * (1 + damping) + 1e-9 : n))
      );
      const step = solve(damped, pull)?.map(([n]) => n!);
      if (!step) break;
      const next = moved(state, step);
      const left = errors(next, size, matches);
      if (energy(left) < energy(now)) {
        better = energy(now) - energy(left) > 1e-12 * (1 + energy(now));
        [state, now] = [next, left];
        damping = Math.max(1e-9, damping / 8);
        if (!better) return { state, cost: energy(now) };
      } else damping *= 6;
    }
    if (!better) break;
  }
  return { state, cost: energy(now) };
}

/** その位置とレンズで、点の見える向きに最もよく合う向き。 */
export function aimed(
  pos: Vec3,
  lens: State,
  size: Size,
  matches: Match[]
): State {
  const focal = Math.exp(lens.zoom) * size.width;
  const unit = (v: Vec3) => scale(v, 1 / (Math.hypot(...v) || 1));
  const rows = rotation(
    matches.map(({ px }) =>
      unit([
        (px[0] - size.width / 2) / focal,
        (size.height / 2 + lens.shiftV * size.height - px[1]) / focal,
        -1,
      ])
    ),
    matches.map(({ at }) => unit(sub(at, pos))),
    "free"
  );
  return { ...lens, pos, rows };
}
const center = (matches: Match[]) =>
  scale(
    matches.reduce((sum, m) => along(sum, m.at, 1), [0, 0, 0] as Vec3),
    1 / matches.length
  );
/** 今の配置が大きく違っても見つけられるよう、点の集まりを囲む所からも探し始める。 */
function starts(now: State, size: Size, matches: Match[], known: boolean) {
  const { length } = widest(matches.map(({ at }) => ({ pos: at })));
  const middle = center(matches);
  const wide = Math.max(
    ...matches.map((m) => Math.hypot(...sub2(m.px, matches[0]!.px)))
  );
  const list = [now, aimed(now.pos, now, size, matches)];
  const zooms = known ? [now.zoom] : [now.zoom, Math.log(0.8), Math.log(2)];
  for (const zoom of zooms) {
    // 点の広がりが、その画素の広がりに見える距離。
    const far = (length * Math.exp(zoom) * size.width) / Math.max(1, wide);
    for (const height of [-0.4, 0.1, 0.6])
      for (let i = 0; i < 8; i++) {
        const turn = (i * Math.PI) / 4;
        const flat = Math.sqrt(1 - height * height);
        list.push(
          aimed(
            along(
              middle,
              [Math.sin(turn) * flat, height, Math.cos(turn) * flat],
              far
            ),
            { ...now, zoom },
            size,
            matches
          )
        );
      }
  }
  return list;
}
const sub2 = (a: Pixel, b: Pixel): Pixel => [a[0] - b[0], a[1] - b[1]];

/** 最も離れた 3 点の面からの離れ。 */
function depthOf(points: Vec3[]) {
  const { a, c, x, length, off } = widest(points.map((pos) => ({ pos })));
  const n = cross(x, sub(c.pos, a.pos));
  const size = Math.hypot(...n) || 1;
  const thick = Math.max(
    ...points.map((p) => Math.abs(dot(sub(p, a.pos), n)) / size)
  );
  return { length, off, thick, n: scale(n, 1 / size) };
}

/** 点 1 つあたりのずれの見積もり。求めた変数の分を除いて割り戻す (ADR 1130 決定 3 と同じ考え)。 */
export const errorOf = (cost: number, points: number, count: number) =>
  Math.sqrt((2 * cost) / Math.max(1, 2 * points - count));

const usable = ({ state, cost }: { state: State; cost: number }) => {
  const ratio = Math.exp(state.zoom);
  return (
    cost < Infinity &&
    ratio >= RATIO[0] &&
    ratio <= RATIO[1] &&
    Math.abs(state.shiftV) <= 10
  );
};
/** 置き方の候補を、よく合う順に返す。unique なら、よく合うものが 1 つ見つかった所で終える。 */
function best(
  now: State,
  size: Size,
  matches: Match[],
  known: boolean,
  unique: boolean
) {
  const count = known ? 6 : 8;
  const near = settle(now, size, matches, count);
  if (
    unique &&
    usable(near) &&
    errorOf(near.cost, matches.length, count) < 3 * AIM
  )
    return [near];
  // 全部を最後まで解くと遅いので、粗く動かして見込みのあるものだけを仕上げる。
  const rough = starts(now, size, matches, known)
    .map((s) => settle(s, size, matches, count, 8))
    .filter(usable)
    .sort((a, b) => a.cost - b.cost)
    .slice(0, 6)
    .map(({ state }) => settle(state, size, matches, count));
  return [near, ...rough].filter(usable).sort((a, b) => a.cost - b.cost);
}

/** 誤差を入れたとき、reach の点の映る位置がどれだけ動くか。最も動く点の値を返す。 */
function spreadOf(
  s: State,
  size: Size,
  matches: Match[],
  count: number,
  error: number,
  reach: Vec3[]
) {
  const rows = slopes(count, (d) => errors(moved(s, d), size, matches));
  if (rows.some((row) => !row)) return Infinity;
  const focal = Math.exp(s.zoom) * size.width;
  const noise = matches.flatMap(({ at }) => {
    const slip = (MEASURE * focal) / seen(s, size, at).depth;
    const n = Math.max(error, Math.hypot(AIM, slip)) ** 2 / 2;
    return [n, n];
  });
  // 変数の桁をそろえてから解く。
  const scales = rows.map((row) => Math.sqrt(product(row!, row!)) || 1);
  const unit = rows.map((row, i) => row!.map((n) => n / scales[i]!));
  const identity = unit.map((_, i) => unit.map((_, k) => (i === k ? 1 : 0)));
  const inverse = solve(
    unit.map((a) => unit.map((b) => product(a, b))),
    identity
  );
  if (!inverse) return Infinity;
  // 点ごとの誤差が、変数にどう伝わるか。
  const gain = inverse.map((row) =>
    noise.map((_, i) =>
      product(
        row,
        unit.map((u) => u[i]!)
      )
    )
  );
  let worst = 0;
  for (const at of reach) {
    if (seen(s, size, at).depth < 0.01) continue;
    const move = slopes(count, (d) =>
      errors(moved(s, d), size, [{ at, px: [0, 0] }])
    );
    if (move.some((row) => !row)) continue;
    let square = 0;
    for (const axis of [0, 1])
      noise.forEach((n, i) => {
        const by = gain.reduce(
          (sum, row, k) => sum + (row[i]! * move[k]![axis]!) / scales[k]!,
          0
        );
        square += by * by * n;
      });
    worst = Math.max(worst, Math.sqrt(square));
  }
  return worst;
}

/**
 * now は今の設定で、出力の解像度と、レンズの値が分かるとき (known) の値をここから取る。
 * reach は、映る位置の確からしさを見る点 (模型の角など)。求めた設定で画面に入るものだけを見る。
 */
export function calibrate(
  matches: Match[],
  now: Optics,
  known: boolean,
  reach: Vec3[]
): Calibrated {
  const need = (known ? MATCHES.known : MATCHES.unknown) - matches.length;
  if (need > 0) return { ok: false, reason: "few", need };
  const { length, off, thick, n } = depthOf(matches.map((m) => m.at));
  if (off < length * FLAT || !length) return { ok: false, reason: "line" };
  if (!known && thick < length * FLAT) return { ok: false, reason: "flat" };
  const count = known ? 6 : 8;
  const from = stateOf(now);
  const thin = thick < length * FLAT * 5;
  const [top, ...rest] = best(from, now, matches, known, !known || !thin);
  const missesOf = (s: State) => {
    const list = errors(s, now, matches)!;
    return matches.map((_, i) => Math.hypot(list[2 * i]!, list[2 * i + 1]!));
  };
  if (!top)
    return {
      ok: false,
      reason: "mismatch",
      misses: matches.map(() => Infinity),
      suspect: null,
    };
  const error = errorOf(top.cost, matches.length, count);
  const misses = missesOf(top.state);
  const suspect = suspectOf(top.state, now, matches, known, error);
  if (error > now.width * MISMATCH)
    return { ok: false, reason: "mismatch", misses, suspect };
  // 平らな面の点だけでは、面の裏表を取り違えたような別の置き方でもほとんど同じに映る。
  const limit = Math.max(3 * AIM, 2 * error);
  if (known && thin) {
    // 取り違えやすいのは、面に垂直な線の反対側から見た置き方。探し漏らさないよう、必ず試す。
    const v = sub(top.state.pos, center(matches));
    const across = along(v, n, -dot(v, n));
    const pos = along(top.state.pos, across, -2);
    rest.push(settle(aimed(pos, top.state, now, matches), now, matches, count));
  }
  const other = rest.find(
    ({ state, cost }) =>
      errorOf(cost, matches.length, count) <= limit &&
      gap(state.pos, top.state.pos) > length * 0.05
  );
  if (known && other) return { ok: false, reason: "twofold" };
  const { state } = top;
  // 映らない角のずれは、見ても意味がない。
  const visible = reach.filter((at) => {
    const { depth, px } = seen(state, now, at);
    const [x, y] = px;
    return depth > 0 && x >= 0 && y >= 0 && x <= now.width && y <= now.height;
  });
  const check = [...matches.map((m) => m.at), ...visible];
  return {
    ok: true,
    fit: {
      pos: state.pos,
      rot: anglesOf(state.rows),
      throwRatio: known ? now.throwRatio : Math.exp(state.zoom),
      shiftV: known ? now.shiftV : state.shiftV,
      misses,
      rms: Math.hypot(...misses) / Math.sqrt(misses.length),
      spread: spreadOf(state, now, matches, count, error, check),
      suspect,
    },
  };
}

/** 1 点ずつ除いて解き直し、残りがはっきりよくそろうものを探す。余りの無いときは見分けられない。 */
function suspectOf(
  state: State,
  size: Size,
  matches: Match[],
  known: boolean,
  error: number
) {
  const count = known ? 6 : 8;
  if (2 * (matches.length - 1) - count < 2 || error < 3 * AIM) return null;
  const left = matches.map((_, i) => {
    const others = matches.filter((_, k) => k !== i);
    const found = settle(state, size, others, count);
    return usable(found) ? errorOf(found.cost, others.length, count) : Infinity;
  });
  const order = left.map((_, i) => i).sort((a, b) => left[a]! - left[b]!);
  const [first, second] = order as [number, number];
  return left[first]! < error / 3 && left[first]! < left[second]! / 2
    ? first
    : null;
}
