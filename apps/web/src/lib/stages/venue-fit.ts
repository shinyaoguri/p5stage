// 大きさの分かる物の角と、そこを照らした出力の画素だけから、プロジェクタと物の位置を一緒に求める (#1449)。
// 物は床に対してまっすぐ立ち、床からの高さは分かっているものとする。位置は m、角度はラジアン。
import { anglesOf } from "./align";
import {
  aimed,
  energy,
  errorOf,
  moved,
  product,
  seen,
  slopes,
  solve,
  stateOf,
  type Lens,
  type Optics,
  type Pixel,
  type Size,
  type State,
} from "./calibrate";
import { along, gap, scale, sub } from "./locate";
import type { Vec3 } from "./model";

/** 会場で合わせる物。`base` は床から下の辺までの高さ。 */
export type Piece = { width: number; height: number; base: number } & (
  { kind: "wall" } | { kind: "box"; depth: number }
);
/** 物の置き場所。`x`・`z` は底の中央、`yaw` は上から見て反時計回り。 */
export interface Spot {
  x: number;
  z: number;
  yaw: number;
}
export interface Lamp extends Lens, Size {
  /** 投射比が分かっているか。レンズシフトは、つまみで動かした量が読めないので、いつも一緒に求める。 */
  known: boolean;
}
export interface Mark {
  lamp: number;
  piece: number;
  /** `cornersOf` の並びでの番号。 */
  corner: number;
  px: Pixel;
}
export interface VenueFit {
  /** 印のあるプロジェクタだけを求める。ほかは null。 */
  lamps: (Optics | null)[];
  spots: (Spot | null)[];
  /** 印ごとの、求めた位置で映る所と合わせた画素との離れ (px)。 */
  misses: number[];
  /** 物の位置の誤差の目安 (m)。基準にした物は 0。 */
  slack: number[];
  /**
   * 位置を 1 つに決められないプロジェクタ。正面から壁 1 枚を照らすと、投射比と距離が打ち消し合う。
   * 合わせた物へ映る所はどの位置でも同じなので、求めたことにして知らせる。
   */
  vague: boolean[];
}
export type Fitted =
  | { ok: true; fit: VenueFit }
  /** 求めるものに対して、合わせた角が足りない。 */
  | { ok: false; reason: "few"; need: number }
  /** ほかのプロジェクタと同じ物を照らしていない。 */
  | { ok: false; reason: "apart"; lamp: number }
  /** 数は足りるが、角が 1 枚の面に偏るなどして物の位置が決まらない。 */
  | { ok: false; reason: "loose" }
  /** 大きさか角の取り違えで、どの置き方でもそろわない。 */
  | { ok: false; reason: "mismatch"; misses: number[] };

/** 正面から見て左上から時計回り。箱は手前の面、奥の面の順。 */
export function cornersOf(piece: Piece): Vec3[] {
  const { width: w, height: h, base } = piece;
  const face = (z: number): Vec3[] => [
    [-w / 2, base + h, z],
    [w / 2, base + h, z],
    [w / 2, base, z],
    [-w / 2, base, z],
  ];
  return piece.kind === "wall"
    ? face(0)
    : [...face(piece.depth / 2), ...face(-piece.depth / 2)];
}
export const standing = ({ x, z, yaw }: Spot, [a, b, c]: Vec3): Vec3 => [
  x + a * Math.cos(yaw) + c * Math.sin(yaw),
  b,
  z - a * Math.sin(yaw) + c * Math.cos(yaw),
];

/** 画素を合わせる誤差 (px)。`calibrate.ts` と同じ仮の値。 */
const AIM = 1;
/** 画面の幅に対して、ずれの見積もりがこれを超えたら合わなかったとみなす。 */
const MISMATCH = 0.01;
/**
 * 位置の誤差の目安がこれを超えたら、決まらないとみなす (m)。プロジェクタの前後のずれは
 * 投射比と打ち消し合い、映る絵をほとんど変えないので、物より緩く見る。
 */
const LOOSE = { piece: 0.15, lamp: 1 };
/** ステージに保存できる投射比。 */
const RATIO = [0.2, 100] as const;

interface Guess {
  lamps: (State | null)[];
  spots: (Spot | null)[];
}
/** 動かす変数の持ち主。 */
interface Part {
  lamp?: number;
  spot?: number;
  count: number;
}

/** 位置と向きの 6 つに、レンズシフトと、分からないときは投射比が加わる。 */
const variables = ({ known }: Lamp) => (known ? 7 : 8);

export function fitVenue(
  pieces: readonly Piece[],
  lamps: readonly Lamp[],
  marks: readonly Mark[]
): Fitted {
  const free = search(pieces, lamps, marks);
  if (!free.ok || !free.fit.vague.some((v, i) => v && !lamps[i]!.known))
    return free;
  // 決まらない投射比は、今の値のままにする。それで角がそろわないときだけ、求めた値を使う。
  const { vague, misses } = free.fit;
  const kept = search(
    pieces,
    lamps.map((lamp, i) => (vague[i] ? { ...lamp, known: true } : lamp)),
    marks
  );
  const most = Math.max(3 * AIM, 2 * Math.max(...misses));
  return kept.ok && Math.max(...kept.fit.misses) <= most
    ? { ok: true, fit: { ...kept.fit, vague } }
    : free;
}

function search(
  pieces: readonly Piece[],
  lamps: readonly Lamp[],
  marks: readonly Mark[]
): Fitted {
  const corners = pieces.map(cornersOf);
  const local = (m: Mark) => corners[m.piece]![m.corner]!;
  const used = (key: "lamp" | "piece") => [
    ...new Set(marks.map((m) => m[key])),
  ];

  const partsOf = ({ lamps: on, spots }: Guess, anchor: number): Part[] => [
    ...on.flatMap((s, lamp) =>
      s ? [{ lamp, count: variables(lamps[lamp]!) }] : []
    ),
    ...spots.flatMap((s, spot) =>
      s && spot !== anchor ? [{ spot, count: 3 }] : []
    ),
  ];
  const total = (parts: Part[]) => parts.reduce((n, p) => n + p.count, 0);
  function nudged(guess: Guess, parts: Part[], d: number[]): Guess {
    const next = { lamps: [...guess.lamps], spots: [...guess.spots] };
    let from = 0;
    for (const { lamp, spot, count } of parts) {
      const by = d.slice(from, (from += count));
      if (lamp !== undefined) {
        if (lamps[lamp]!.known) by.splice(6, 0, 0);
        next.lamps[lamp] = moved(next.lamps[lamp]!, by);
      } else {
        const { x, z, yaw } = next.spots[spot!]!;
        next.spots[spot!] = {
          x: x + by[0]!,
          z: z + by[1]!,
          yaw: yaw + by[2]!,
        };
      }
    }
    return next;
  }
  const covered = ({ lamps: on, spots }: Guess) =>
    marks.filter((m) => on[m.lamp] && spots[m.piece]);
  function errors({ lamps: on, spots }: Guess, list: readonly Mark[]) {
    const out: number[] = [];
    for (const m of list) {
      const { depth, px } = seen(
        on[m.lamp]!,
        lamps[m.lamp]!,
        standing(spots[m.piece]!, local(m))
      );
      if (depth < 0.01) return null;
      out.push(px[0] - m.px[0], px[1] - m.px[1]);
    }
    return out;
  }

  /** 減衰付きの最小二乗。 */
  function settle(from: Guess, anchor: number, most = 80) {
    const parts = partsOf(from, anchor);
    const list = covered(from);
    let guess = from;
    let now = errors(guess, list);
    let damping = 1e-2;
    for (let turn = 0; now && turn < most; turn++) {
      const base = guess;
      const rows = slopes(total(parts), (d) =>
        errors(nudged(base, parts, d), list)
      );
      if (rows.some((row) => !row)) break;
      const normal = rows.map((a) => rows.map((b) => product(a!, b!)));
      const pull = rows.map((row) => [-product(row!, now!)]);
      const before = energy(now);
      for (let attempt = 0; attempt < 10; attempt++) {
        const step = solve(
          normal.map((row, i) =>
            row.map((n, k) => (i === k ? n * (1 + damping) + 1e-9 : n))
          ),
          pull
        );
        if (!step) break;
        const next = nudged(
          guess,
          parts,
          step.map(([n]) => n!)
        );
        const left = errors(next, list);
        if (energy(left) < before) {
          [guess, now] = [next, left];
          damping = Math.max(1e-9, damping / 8);
          break;
        }
        damping *= 6;
      }
      if (before - energy(now) <= 1e-9 * (1 + energy(now))) break;
    }
    return { guess, cost: energy(now), list, count: total(parts) };
  }
  type Settled = ReturnType<typeof settle>;

  const wide = (list: readonly Mark[]) =>
    Math.max(
      1,
      ...list.flatMap((a) =>
        list.map((b) => Math.hypot(a.px[0] - b.px[0], a.px[1] - b.px[1]))
      )
    );
  const span = (points: Vec3[]) =>
    Math.max(...points.flatMap((a) => points.map((b) => gap(a, b))));
  const middle = (points: Vec3[]) =>
    scale(
      points.reduce((sum, p) => along(sum, p, 1), [0, 0, 0] as Vec3),
      1 / points.length
    );
  const lensOf = (lamp: number, zoom?: number): State => ({
    ...stateOf({ ...lamps[lamp]!, pos: [0, 0, 0], rot: [0, 0, 0] }),
    ...(zoom !== undefined && { zoom }),
  });
  /** 置いてある物を囲む所から、その物へ向けたプロジェクタ。 */
  function around(lamp: number, spots: Guess["spots"]) {
    const list = marks.filter((m) => m.lamp === lamp && spots[m.piece]);
    const matches = list.map((m) => ({
      at: standing(spots[m.piece]!, local(m)),
      px: m.px,
    }));
    const points = matches.map(({ at }) => at);
    const size = lamps[lamp]!;
    const own = lensOf(lamp);
    const zooms = size.known
      ? [own.zoom]
      : [own.zoom, Math.log(0.6), Math.log(1.2), Math.log(2.2)];
    return zooms.flatMap((zoom) => {
      const far = (span(points) * Math.exp(zoom) * size.width) / wide(list);
      return [-0.2, 0.2, 0.6].flatMap((height) =>
        Array.from({ length: 8 }, (_, i) => {
          const turn = (i * Math.PI) / 4;
          const flat = Math.sqrt(1 - height * height);
          const way: Vec3 = [
            Math.sin(turn) * flat,
            height,
            Math.cos(turn) * flat,
          ];
          return aimed(
            along(middle(points), way, far),
            lensOf(lamp, zoom),
            size,
            matches
          );
        })
      );
    });
  }
  /** 見かけの大きさの距離に置き、向きは画素に近いものを選ぶ。 */
  function put(guess: Guess, piece: number): Guess {
    const lamp = guess.lamps.findIndex(
      (s, i) => s && marks.some((m) => m.lamp === i && m.piece === piece)
    );
    const list = marks.filter((m) => m.lamp === lamp && m.piece === piece);
    const state = guess.lamps[lamp]!;
    const size = lamps[lamp]!;
    const focal = Math.exp(state.zoom) * size.width;
    const points = list.map(local);
    const far = (span(points) * focal) / wide(list);
    const [u, v] = [0, 1].map(
      (k) => list.reduce((sum, m) => sum + m.px[k]!, 0) / list.length
    ) as Pixel;
    const ray: Vec3 = [
      (u - size.width / 2) / focal,
      ((0.5 + state.shiftV) * size.height - v) / focal,
      -1,
    ];
    const at = state.rows.map(
      (row, i) => state.pos[i]! + product(row, ray) * far
    ) as Vec3;
    const options = Array.from({ length: 8 }, (_, i) => {
      const yaw = (i * Math.PI) / 4;
      const [x, , z] = sub(at, standing({ x: 0, z: 0, yaw }, middle(points)));
      const spots = [...guess.spots];
      spots[piece] = { x, z, yaw };
      const next = { ...guess, spots };
      return { next, cost: energy(errors(next, list)) };
    });
    return options.reduce((a, b) => (b.cost < a.cost ? b : a)).next;
  }
  const by = (a: Settled, b: Settled) => a.cost - b.cost;
  /** 多くの始まりを粗く動かし、見込みのあるものだけを仕上げる。 */
  const refined = (from: Guess[], anchor: number) =>
    from
      .map((g) => settle(g, anchor, 12))
      .sort(by)
      .slice(0, 8)
      .map(({ guess }) => settle(guess, anchor))
      .sort(by);

  // 角の多いプロジェクタから始め、同じ物を照らす次のプロジェクタへ広げる。
  const count = (lamp: number) => marks.filter((m) => m.lamp === lamp).length;
  const order = used("lamp").sort((a, b) => count(b) - count(a));
  const first = order[0];
  if (first === undefined) return { ok: false, reason: "few", need: 4 };
  const partial = (list: readonly Mark[]) => {
    const on = new Set(list.map((m) => m.lamp));
    const has = new Set(list.map((m) => m.piece));
    const need =
      [...on].reduce((n, i) => n + variables(lamps[i]!), 0) +
      3 * (has.size - 1);
    return Math.ceil(need / 2) - list.length;
  };
  const need = partial(marks);
  if (need > 0) return { ok: false, reason: "few", need };

  const seenBy = (lamp: number) =>
    used("piece").filter((p) =>
      marks.some((m) => m.lamp === lamp && m.piece === p)
    );
  const weight = (p: number) =>
    marks.filter((m) => m.lamp === first && m.piece === p).length;
  const near = seenBy(first).sort((a, b) => weight(b) - weight(a));
  const anchor = near[0]!;
  const nobody = lamps.map(() => null);
  const origin = pieces.map((_, i) =>
    i === anchor ? { x: 0, z: 0, yaw: 0 } : null
  );
  let found = refined(
    around(first, origin).map((state) => {
      let guess: Guess = { lamps: [...nobody], spots: origin };
      guess.lamps[first] = state;
      for (const piece of near.slice(1)) guess = put(guess, piece);
      return guess;
    }),
    anchor
  );
  const waiting = order.slice(1);
  while (waiting.length) {
    const { spots } = found[0]!.guess;
    const at = waiting.findIndex((lamp) => seenBy(lamp).some((p) => spots[p]));
    if (at < 0) return { ok: false, reason: "apart", lamp: waiting[0]! };
    const [lamp] = waiting.splice(at, 1) as [number];
    found = refined(
      found.slice(0, 2).flatMap(({ guess }) =>
        around(lamp, guess.spots).map((state) => {
          let next: Guess = { ...guess, lamps: [...guess.lamps] };
          next.lamps[lamp] = state;
          for (const p of seenBy(lamp)) if (!next.spots[p]) next = put(next, p);
          return next;
        })
      ),
      anchor
    );
  }

  const top = found[0]!;
  const list = errors(top.guess, marks);
  const misses = marks.map((_, i) =>
    list ? Math.hypot(list[2 * i]!, list[2 * i + 1]!) : Infinity
  );
  const error = errorOf(top.cost, marks.length, top.count);
  if (!(error <= lamps[first]!.width * MISMATCH))
    return { ok: false, reason: "mismatch", misses };
  const slack = slackOf(top, Math.max(AIM, error));
  const ratios = top.guess.lamps.map((s) => (s ? Math.exp(s.zoom) : 1));
  if (
    Math.max(...slack.spots) > LOOSE.piece ||
    Math.min(...ratios) < RATIO[0] ||
    Math.max(...ratios) > RATIO[1]
  )
    return { ok: false, reason: "loose" };
  // 同じくらいよく合う別の置き方が残るときは、どちらかを当て推量で出さない。
  const limit = Math.max(3 * AIM, 2 * error);
  const others = found.filter(
    ({ cost }) => errorOf(cost, marks.length, top.count) <= limit
  );
  const most = Math.max(0.1, 6 * Math.max(...slack.spots));
  if (others.some(({ guess }) => spotsApart(guess, top.guess) > most))
    return { ok: false, reason: "loose" };
  const vague = top.guess.lamps.map(
    (s, i) =>
      !!s &&
      (slack.lamps[i]! > LOOSE.lamp ||
        others.some(({ guess }) => gap(guess.lamps[i]!.pos, s.pos) > 4 * most))
  );
  return {
    ok: true,
    fit: {
      lamps: top.guess.lamps.map(
        (s, i) =>
          s && {
            pos: s.pos,
            rot: anglesOf(s.rows),
            throwRatio: Math.exp(s.zoom),
            shiftV: s.shiftV,
            width: lamps[i]!.width,
            height: lamps[i]!.height,
          }
      ),
      spots: top.guess.spots,
      misses,
      slack: slack.spots,
      vague,
    },
  };

  /** 物の位置の、いちばん大きな違い。 */
  function spotsApart(a: Guess, b: Guess) {
    return Math.max(
      ...a.spots.map((s, i) => {
        const o = b.spots[i];
        return s && o ? Math.hypot(s.x - o.x, s.z - o.z) : 0;
      })
    );
  }
  /** 画素の誤差が、物とプロジェクタの位置に伝わる量 (m)。決まらないものは Infinity。 */
  function slackOf({ guess, list }: Settled, sigma: number) {
    const parts = partsOf(guess, anchor);
    const out = {
      // 照らしていない物は、求めていないので数えない。
      spots: guess.spots.map((s, i) => (s && i !== anchor ? Infinity : 0)),
      lamps: lamps.map(() => Infinity),
    };
    const rows = slopes(total(parts), (d) =>
      errors(nudged(guess, parts, d), list)
    );
    if (rows.some((row) => !row)) return out;
    const scales = rows.map((row) => Math.sqrt(product(row!, row!)) || 1);
    const unit = rows.map((row, i) => row!.map((n) => n / scales[i]!));
    const inverse = solve(
      unit.map((a) => unit.map((b) => product(a, b))),
      unit.map((_, i) => unit.map((_, k) => (i === k ? 1 : 0)))
    );
    if (!inverse) return out;
    let from = 0;
    for (const { lamp, spot, count: n } of parts) {
      const wideBy = (k: number) =>
        (inverse[from + k]![from + k]! * sigma ** 2) / scales[from + k]! ** 2;
      const axes = lamp === undefined ? [0, 1] : [0, 1, 2];
      const slip = Math.sqrt(axes.reduce((sum, k) => sum + wideBy(k), 0));
      if (Number.isNaN(slip)) continue;
      if (spot !== undefined) out.spots[spot] = slip;
      else out.lamps[lamp!] = slip;
      from += n;
    }
    return out;
  }
}
