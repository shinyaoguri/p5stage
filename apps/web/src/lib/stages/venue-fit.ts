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

export type SizeKey = "width" | "height" | "depth";
/** 会場で合わせる物。`base` は床から下の辺までの高さ。 */
export type Piece = { width: number; height: number; base: number } & (
  | { kind: "wall" }
  | {
      kind: "box";
      depth: number;
      /** 測っておらず、光から求める大きさ (#1480)。今の値は、始める所の見当。 */
      free?: readonly SizeKey[];
    }
  /**
   * 直角につながる 2 面 (#1480)。机に立てた 2 枚の板や、部屋の隅。`width` は向かって右の面、
   * `depth` は左の面の幅。`open` は直角からのずれ (ラジアン) で、光から求める。
   */
  | { kind: "corner"; depth: number; open?: number }
  /** 壁と、その手前の床 (#1492)。`width` と `height` は壁、`depth` は床の奥行き。角の無い所は目印を貼る。 */
  | { kind: "floor"; depth: number }
);
/**
 * 物の置き場所。`x`・`z` は底の中央 (直角の 2 面では合わせ目、壁と床では境の中央)、`yaw` は上から見て反時計回り。
 */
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
  /** 光から求めた大きさと開きを入れた物。 */
  pieces: Piece[];
  /** 印ごとの、求めた位置で映る所と合わせた画素との離れ (px)。まだ決まらない物の印は入らない。 */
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

/** 正面から見て左上から時計回り。箱は手前の面、奥の面の順。直角の 2 面は、左・合わせ目・右。壁と床は、壁の後に床の手前の右・左。 */
export function cornersOf(piece: Piece): Vec3[] {
  const { width: w, height: h, base } = piece;
  if (piece.kind === "corner") {
    const { depth: d, open = 0 } = piece;
    const left = [Math.sin(open) * d, Math.cos(open) * d] as const;
    const row = (y: number): Vec3[] => [
      [left[0], y, left[1]],
      [0, y, 0],
      [w, y, 0],
    ];
    return [...row(base + h), ...row(base).reverse()];
  }
  const face = (z: number): Vec3[] => [
    [-w / 2, base + h, z],
    [w / 2, base + h, z],
    [w / 2, base, z],
    [-w / 2, base, z],
  ];
  if (piece.kind === "floor")
    return [
      ...face(0),
      [w / 2, base, piece.depth],
      [-w / 2, base, piece.depth],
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
/** 直角に立てたつもりの 2 面の、開きのずれの見込み。これを超えるほど、角を動かした結果とみなさない。 */
const SQUARE = 0.05;
/** 同じ置き方とみなす離れ (m)。 */
const SAME = 0.02;
/** ステージに保存できる投射比。 */
const RATIO = [0.2, 100] as const;

interface Guess {
  lamps: (State | null)[];
  spots: (Spot | null)[];
  pieces: readonly Piece[];
}
type Key = keyof Spot | SizeKey | "open";
/** 動かす変数の持ち主。プロジェクタか、物のどちらか。 */
type Part = { count: number } & (
  | { lamp: number; spot?: undefined }
  | { spot: number; lamp?: undefined; keys: Key[] }
);
/** 大きさをすべて測った物。これだけで先にプロジェクタを決める。 */
const firm = (piece: Piece) => piece.kind !== "box" || !piece.free?.length;
/** 手前を客席に向けた、直角の 2 面の向き。 */
const FACING = -Math.PI / 4;
/** 何も決まっていないときの向き。内側を手前へ向ける。 */
export const facing = ({ kind }: Piece) => (kind === "corner" ? FACING : 0);
/** 向きの違う面がつながっていて、それだけでプロジェクタが決まる物。前に置いた箱を測らなくてよくなる。 */
export const deep = ({ kind }: Piece) => kind === "corner" || kind === "floor";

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
  const shapes = new WeakMap<Piece, Vec3[]>();
  /** 物の角。開きと大きさを動かしたときだけ作り直す。 */
  function local({ pieces: list }: Pick<Guess, "pieces">, m: Mark) {
    const piece = list[m.piece]!;
    const have = shapes.get(piece) ?? cornersOf(piece);
    shapes.set(piece, have);
    return have[m.corner]!;
  }
  const basis = marks.filter((m) => firm(pieces[m.piece]!));
  const used = (key: "lamp" | "piece") => [
    ...new Set(basis.map((m) => m[key])),
  ];

  const keysOf = (piece: Piece): Key[] =>
    piece.kind === "corner"
      ? ["open"]
      : piece.kind === "box"
        ? [...(piece.free ?? [])]
        : [];
  const partsOf = ({ lamps: on, spots }: Guess, anchor: number): Part[] => [
    ...on.flatMap((s, lamp) =>
      s ? [{ lamp, count: variables(lamps[lamp]!) }] : []
    ),
    ...spots.flatMap((s, spot) => {
      const keys: Key[] = [
        ...(spot === anchor ? [] : (["x", "z", "yaw"] as const)),
        ...keysOf(pieces[spot]!),
      ];
      return s && keys.length ? [{ spot, keys, count: keys.length }] : [];
    }),
  ];
  const total = (parts: Part[]) => parts.reduce((n, p) => n + p.count, 0);
  function nudged(guess: Guess, parts: Part[], d: number[]): Guess {
    const next = {
      lamps: [...guess.lamps],
      spots: [...guess.spots],
      pieces: [...guess.pieces],
    };
    let from = 0;
    for (const part of parts) {
      const by = d.slice(from, (from += part.count));
      if (part.lamp !== undefined) {
        if (lamps[part.lamp]!.known) by.splice(6, 0, 0);
        next.lamps[part.lamp] = moved(next.lamps[part.lamp]!, by);
        continue;
      }
      const spot = { ...next.spots[part.spot]! };
      const size: Partial<Record<SizeKey | "open", number>> = {};
      const old = next.pieces[part.spot]! as Partial<
        Record<SizeKey | "open", number>
      >;
      part.keys.forEach((key, i) => {
        if (key === "x" || key === "z" || key === "yaw") spot[key] += by[i]!;
        else if (key === "open") size.open = (old.open ?? 0) + by[i]!;
        // 大きさは対数で動かす。負にならない。
        else size[key] = old[key]! * Math.exp(by[i]!);
      });
      next.spots[part.spot] = spot;
      if (Object.keys(size).length)
        next.pieces[part.spot] = { ...next.pieces[part.spot]!, ...size };
    }
    return next;
  }
  const covered = ({ lamps: on, spots }: Guess, from = marks) =>
    from.filter((m) => on[m.lamp] && spots[m.piece]);
  /** 印ごとの縦横のずれの後に、直角からの開きを、合わせる誤差と釣り合う重さで並べる。 */
  function errors(guess: Guess, list: readonly Mark[]) {
    const { lamps: on, spots } = guess;
    const out: number[] = [];
    for (const m of list) {
      const { depth, px } = seen(
        on[m.lamp]!,
        lamps[m.lamp]!,
        standing(spots[m.piece]!, local(guess, m))
      );
      if (depth < 0.01) return null;
      out.push(px[0] - m.px[0], px[1] - m.px[1]);
    }
    guess.pieces.forEach((piece, i) => {
      if (piece.kind === "corner" && spots[i])
        out.push(((piece.open ?? 0) / SQUARE) * AIM);
    });
    return out;
  }

  /** 変数を 1 つずつ動かしたときの、ずれの動き。その変数の持ち主が関わる印だけを計算し直す。 */
  function changes(guess: Guess, parts: Part[], list: readonly Mark[]) {
    const corners = guess.pieces.flatMap((piece, i) =>
      piece.kind === "corner" && guess.spots[i] ? [i] : []
    );
    return parts.flatMap((part) => {
      const mine = (m: Mark) =>
        part.lamp !== undefined ? m.lamp === part.lamp : m.piece === part.spot;
      const own = list.filter(mine);
      const at = list.flatMap((m, i) => (mine(m) ? [2 * i, 2 * i + 1] : []));
      // 開きの見込みは、いつも末尾に並ぶ。
      at.push(...corners.map((_, i) => 2 * list.length + i));
      return slopes(part.count, (d) =>
        errors(nudged(guess, [part], d), own)
      ).map((some) => {
        if (!some) return null;
        const row = new Array<number>(2 * list.length + corners.length).fill(0);
        some.forEach((n, i) => (row[at[i]!] = n));
        return row;
      });
    });
  }

  /** 減衰付きの最小二乗。 */
  function descend(
    from: Guess,
    parts: Part[],
    list: readonly Mark[],
    most: number
  ) {
    let guess = from;
    let now = errors(guess, list);
    let damping = 1e-2;
    for (let turn = 0; now && turn < most; turn++) {
      const base = guess;
      const rows = changes(base, parts, list);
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
    return { guess, cost: energy(now) };
  }
  function settle(from: Guess, anchor: number, most = 80) {
    const parts = partsOf(from, anchor);
    const list = covered(from);
    const { guess, cost } = descend(from, parts, list, most);
    // 開きは、直角に近いという見込みが 1 つ分の手がかりになるので数えない。
    const square = guess.pieces.filter(
      (piece, i) => piece.kind === "corner" && guess.spots[i]
    ).length;
    return { guess, cost, list, count: total(parts) - square };
  }
  /** プロジェクタが、直角の 2 面や壁と床の内側にあるか。裏から照らす置き方も、同じくらいよく合う。 */
  const inside = ({ lamps: on, spots, pieces: shapes }: Guess) =>
    basis.every((m) => {
      const piece = shapes[m.piece]!;
      const [state, spot] = [on[m.lamp], spots[m.piece]];
      if (!deep(piece) || !state || !spot) return true;
      const [x, y, z] = sub(state.pos, [spot.x, piece.base, spot.z]);
      const [c, s] = [Math.cos(spot.yaw), Math.sin(spot.yaw)];
      const front = y > 0 && x * s + z * c > 0;
      return front && (piece.kind === "floor" || x * c - z * s > 0);
    });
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
    const list = basis.filter((m) => m.lamp === lamp && spots[m.piece]);
    const matches = list.map((m) => ({
      at: standing(spots[m.piece]!, local({ pieces }, m)),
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
    const points = list.map((m) => local(guess, m));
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
  const by = (a: { cost: number }, b: { cost: number }) => a.cost - b.cost;
  /**
   * 同じ所へ落ちたものをまとめ、違う置き方だけを良い順に残す。角が 4 つだけのプロジェクタでは、
   * 同じくらいよく合う置き方が 2 つ以上あり、後から足す物で初めて見分けられる。
   */
  const distinct = <T extends { guess: Guess }>(list: T[]) =>
    list.reduce<T[]>(
      (kept, x) =>
        kept.some(
          ({ guess }) =>
            spotsApart(guess, x.guess) < SAME &&
            guess.lamps.every(
              (s, i) => !s || gap(s.pos, x.guess.lamps[i]!.pos) < SAME
            )
        )
          ? kept
          : [...kept, x],
      []
    );
  /** 角がそろわない置き方は、ほかにあれば捨てる。 */
  const plausible = ([top, ...rest]: Settled[]) => [
    top!,
    ...rest.filter(
      (x) =>
        errorOf(x.cost, x.list.length, x.count) <=
        lamps[first!]!.width * MISMATCH
    ),
  ];
  /**
   * 多くの始まりを粗く動かし、見込みのあるものだけを仕上げる。`fresh` は、新しく置いたプロジェクタ。
   * 粗く動かす間は、そのプロジェクタと、一緒に置いた物だけを動かし、前から決まっている物は止めておく。
   */
  const refined = (
    from: Guess[],
    anchor: number,
    fresh?: { lamp: number; known: Guess["spots"] }
  ) => {
    const rough = (guess: Guess) => {
      if (!fresh) return settle(guess, anchor, 12);
      const parts = partsOf(guess, anchor).filter((part) =>
        part.lamp !== undefined
          ? part.lamp === fresh.lamp
          : !fresh.known[part.spot]
      );
      const own = covered(guess).filter((m) => m.lamp === fresh.lamp);
      return descend(guess, parts, own, 12);
    };
    const list = distinct(from.filter(inside).map(rough).sort(by))
      .slice(0, 8)
      .map(({ guess }) => settle(guess, anchor))
      .sort(by);
    const front = list.filter(({ guess }) => inside(guess));
    return plausible(distinct(front.length ? front : list));
  };

  // 角の多いプロジェクタから始め、同じ物を照らす次のプロジェクタへ広げる。
  const count = (lamp: number) => basis.filter((m) => m.lamp === lamp).length;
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
  const need = partial(basis);
  if (need > 0) return { ok: false, reason: "few", need };

  const seenBy = (lamp: number) =>
    used("piece").filter((p) =>
      basis.some((m) => m.lamp === lamp && m.piece === p)
    );
  // 奥行きのある 2 面が、いちばんよい基準になる。
  const weight = (p: number) =>
    basis.filter((m) => m.lamp === first && m.piece === p).length +
    (deep(pieces[p]!) ? 1 : 0);
  const near = seenBy(first).sort((a, b) => weight(b) - weight(a));
  const anchor = near[0]!;
  const nobody = lamps.map(() => null);
  const origin = pieces.map((_, i) =>
    i === anchor ? { x: 0, z: 0, yaw: facing(pieces[i]!) } : null
  );
  let found = refined(
    around(first, origin).map((state) => {
      let guess: Guess = { lamps: [...nobody], spots: origin, pieces };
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
      anchor,
      { lamp, known: spots }
    );
  }

  // プロジェクタが決まってから、大きさの分からない箱を足して、全部を一緒に直す。
  const loose = pieces.flatMap((piece, i) => (firm(piece) ? [] : [i]));
  if (loose.length)
    found = found
      .slice(0, 4)
      .map(({ guess }) => settle(loose.reduce(measured, guess), anchor))
      // 同じ角の数で比べる。箱を置けない置き方は、その角を数えない分だけ、よく合って見える。
      .sort((a, b) => b.list.length - a.list.length || by(a, b))
      .filter((x, _, [most]) => x.list.length === most!.list.length);

  const top = found[0]!;
  const list = errors(top.guess, top.list);
  const misses = top.list.map((_, i) =>
    list ? Math.hypot(list[2 * i]!, list[2 * i + 1]!) : Infinity
  );
  const error = errorOf(top.cost, top.list.length, top.count);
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
    (other) => errorOf(other.cost, other.list.length, other.count) <= limit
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
      pieces: [...top.guess.pieces],
      misses,
      slack: slack.spots,
      vague,
    },
  };

  /** 決まったプロジェクタから、大きさの分からない箱を置く。角が足りず決まらなければ置かない。 */
  function measured(guess: Guess, piece: number): Guess {
    const list = marks.filter((m) => m.piece === piece && guess.lamps[m.lamp]);
    const keys: Key[] = ["x", "z", "yaw", ...keysOf(pieces[piece]!)];
    if (2 * list.length < keys.length + 2) return guess;
    const part: Part = { spot: piece, keys, count: keys.length };
    // 下の辺の高さは分かっているので、照らした線がその高さを通る所のあたりから始める。
    const { base } = pieces[piece]!;
    const reach = list.flatMap((m) => {
      const state = guess.lamps[m.lamp]!;
      const { width, height } = lamps[m.lamp]!;
      const focal = Math.exp(state.zoom) * width;
      const ray: Vec3 = [
        (m.px[0] - width / 2) / focal,
        ((0.5 + state.shiftV) * height - m.px[1]) / focal,
        -1,
      ];
      const way = state.rows.map((row) => product(row, ray)) as Vec3;
      const far = (base - state.pos[1]) / way[1];
      return far > 0 ? [along(state.pos, way, far)] : [];
    });
    if (!reach.length) return guess;
    const [x, , z] = middle(reach);
    const wide = Math.max(0.05, span(reach) / 2);
    const start = { ...pieces[piece]! };
    for (const key of keysOf(start) as SizeKey[])
      Object.assign(start, { [key]: wide });
    const tries = Array.from({ length: 8 }, (_, i) => {
      const spots = [...guess.spots];
      const shapes = [...guess.pieces];
      spots[piece] = { x, z, yaw: (i * Math.PI) / 4 };
      shapes[piece] = start;
      return descend({ ...guess, spots, pieces: shapes }, [part], list, 60);
    }).sort((a, b) => a.cost - b.cost);
    const best = tries[0]!;
    const rows = slopes(part.count, (d) =>
      errors(nudged(best.guess, [part], d), list)
    );
    const slip = spreadOf(rows, AIM);
    const sure =
      Number.isFinite(best.cost) &&
      slip !== null &&
      Math.hypot(slip[0]!, slip[1]!) <= LOOSE.piece &&
      slip.slice(3).every((n) => n <= 0.5);
    return sure ? best.guess : guess;
  }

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
    const slip = spreadOf(changes(guess, parts, list), sigma);
    if (!slip) return out;
    let from = 0;
    for (const part of parts) {
      const own = slip.slice(from, (from += part.count));
      if (part.lamp !== undefined)
        out.lamps[part.lamp] = Math.hypot(...own.slice(0, 3));
      else if (part.spot !== anchor)
        out.spots[part.spot] = Math.hypot(...own.slice(0, 2));
    }
    return out;
  }
  /** 画素の誤差が、変数のそれぞれに伝わる量。求まらなければ null。 */
  function spreadOf(rows: (number[] | null)[], sigma: number) {
    if (rows.some((row) => !row)) return null;
    const scales = rows.map((row) => Math.sqrt(product(row!, row!)) || 1);
    const unit = rows.map((row, i) => row!.map((n) => n / scales[i]!));
    const inverse = solve(
      unit.map((a) => unit.map((b) => product(a, b))),
      unit.map((_, i) => unit.map((_, k) => (i === k ? 1 : 0)))
    );
    // 決まらない変数は Infinity にする。
    return (
      inverse?.map((row, i) =>
        row[i]! > 0 ? (Math.sqrt(row[i]!) * sigma) / scales[i]! : Infinity
      ) ?? null
    );
  }
}
