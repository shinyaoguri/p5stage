/**
 * トップのヒーローで組み替わり続ける、立体のロゴの形 (#1221 / ADR 1221)。
 *
 * ロゴ (ADR 0080) を真上から見たステージとみなす。真上から見ると p、正面から見ると 5。
 * **守るのはこの 2 つだけ**で、横から見た形は種から毎回作る。決めうちの絵柄は持たない。
 *
 * 1. 立方体の細かさを選ぶ (5 の太さを 1・2・4 等分)
 * 2. 空間に「点数の場」を作る。平面・波・球・輪・市松を、鏡映・ねじれ・掛け合わせで組む
 * 3. 5 のマスごとに、奥行きの中でいちばん点数の高い立方体を 1 個置く。これで正面は必ず 5 になる
 * 4. 残りを点数の高い順に、ランダムに決めた個数まで足す
 *
 * 立方体は p の平面の中にしか置かない。上に載る床 (p) からはみ出さないので、真上は必ず p になる。
 *
 * 次の形へは、立方体が自分のマスの奥行き方向にだけすべって移る (`planMoves`)。マスを離れないので、
 * 途中のどの瞬間も 5 と p は崩れない。
 *
 * 長さの単位はロゴと同じ 32 の方眼の目。x は右、y は上、z は手前 (ロゴの下) が正。
 * DOM にも three.js にも依存しない (`test/logo-form.test.ts` が規則を縛る)。
 */

/** 5 と p の幅 (目)。ロゴの P の外形と同じ (ADR 0080 決定 2)。 */
export const LOGO_WIDTH = 22;
/** 5 の太さ (目)。幅 22 目に 4 本ぶん並ぶ。 */
const STROKE = LOGO_WIDTH / 4;
/** 5 の高さ (目)。横の棒 3 本と、縦の棒 2 本。 */
export const LOGO_HEIGHT = STROKE * 5;
/** 方眼の中での p の左端 (= 上端)。 */
export const LOGO_ORIGIN = 5;
/** p の膨らみの手前の端。 */
export const LOGO_NEAR = LOGO_ORIGIN + LOGO_WIDTH;
/** p の脚の右端と、手前の端。 */
export const LEG_RIGHT = 11;
export const LEG_NEAR = 32;

/**
 * 細かさ = 5 の太さを何等分するか。どの 2 つも割り切れるので、細かさの違う形へ移るときに、
 * 大きい立方体を同じ場所で小さい立方体に分けられる。
 */
export type LogoDetail = 1 | 2 | 4;
const DETAILS: readonly LogoDetail[] = [1, 2, 2, 4, 4];

/** 5 を作るマス。`col` は左から、`row` は下から数える。 */
export interface LogoCell {
  readonly col: number;
  readonly row: number;
}

/** 1 つの形。 */
export interface LogoForm {
  readonly seed: number;
  readonly detail: LogoDetail;
  readonly cells: readonly LogoCell[];
  /**
   * マスごとの、立方体のある奥行きの番号 (小さい順、重複なし)。0 は p の膨らみのいちばん手前。
   * 負の番号は p の脚の先で、脚の幅に収まるマスだけが持てる。
   */
  readonly lanes: readonly (readonly number[])[];
}

/** 1 個の立方体の動き。`from` と `to` は奥行きの番号。 */
export interface CubeMove extends LogoCell {
  readonly from: number;
  readonly to: number;
  /** 動き出すまでの遅れ (0〜1)。同じマスの立方体は同じ値で、追い越さない。 */
  readonly delay: number;
}

export interface LogoTransition {
  readonly detail: LogoDetail;
  readonly moves: readonly CubeMove[];
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

export function cubeSize(detail: LogoDetail): number {
  return STROKE / detail;
}

/** 種から 0〜1 の乱数の列を作る (mulberry32)。 */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickFrom<T>(list: readonly T[], random: () => number): T {
  const item = list[Math.floor(random() * list.length)];
  if (item === undefined) throw new Error("空の一覧からは選べない");
  return item;
}

/** 5 のマス。下から、横の棒・右の縦棒・横の棒・左の縦棒・横の棒。 */
export function logoCells(detail: LogoDetail): LogoCell[] {
  const count = 4 * detail;
  const cells: LogoCell[] = [];
  for (let row = 0; row < 5 * detail; row++) {
    const band = Math.floor(row / detail);
    const first = band === 1 ? count - detail : 0;
    const last = band === 3 ? detail : count;
    for (let col = first; col < last; col++) cells.push({ col, row });
  }
  return cells;
}

/** そのマスで使える、いちばん手前の奥行きの番号。脚の幅に収まるマスだけが脚の先へ出られる。 */
export function nearestDepth(detail: LogoDetail, col: number): number {
  const size = cubeSize(detail);
  if (LOGO_ORIGIN + (col + 1) * size > LEG_RIGHT) return 0;
  return -Math.floor((LEG_NEAR - LOGO_NEAR) / size);
}

type Point = readonly [number, number, number];
type Score = (p: Point) => number;

/** 空間の 1 点に点数を付ける関数を、乱数から組み立てる。座標はどの軸も -1〜1 (右・上・奥が正)。 */
function scoreField(random: () => number): Score {
  const span = (a: number, b: number): number => lerp(a, b, random());
  const axis = (): Point => {
    const v = [span(-1, 1), span(-1, 1), span(-1, 1)] as const;
    const length = Math.hypot(...v) || 1;
    return [v[0] / length, v[1] / length, v[2] / length];
  };
  const dot = (a: Point, b: Point): number =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const distance = (a: Point, b: Point): number =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  const shapes: readonly (() => Score)[] = [
    // 平面
    () => {
      const k = axis();
      return (p) => dot(k, p);
    },
    // 波
    () => {
      const k = axis();
      const pitch = span(2, 7);
      const phase = span(0, 7);
      return (p) => Math.sin(dot(k, p) * pitch + phase);
    },
    // 球
    () => {
      const c: Point = [span(-0.6, 0.6), span(-0.8, 0.8), span(-0.8, 0.8)];
      return (p) => 1 - distance(p, c);
    },
    // 輪 (球の殻)
    () => {
      const c: Point = [0, span(-0.6, 0.6), span(-0.6, 0.6)];
      const radius = span(0.4, 1);
      return (p) => 0.6 - 2 * Math.abs(distance(p, c) - radius);
    },
    // 入り組んだ面
    () => {
      const pitch = span(2, 5);
      const phase = span(0, 7);
      return ([x, y, z]) =>
        Math.sin(y * pitch + phase) * Math.cos(z * pitch) +
        Math.sin(z * pitch + phase) * Math.cos(x * pitch);
    },
    // 市松
    () => {
      const pitch = span(1.5, 4);
      return ([, y, z]) =>
        (Math.floor(y * pitch + 9) + Math.floor(z * pitch + 9)) % 2
          ? 0.8
          : -0.8;
    },
  ];
  const joins: readonly ((a: number, b: number) => number)[] = [
    (a, b) => a + b,
    (a, b) => a * b * 1.6,
    (a, b) => Math.max(a, b),
    (a, b) => Math.min(a, b),
    (a, b) => a - Math.abs(b),
  ];

  const first = pickFrom(shapes, random)();
  const second = pickFrom(shapes, random)();
  const third = pickFrom(shapes, random)();
  const join = pickFrom(joins, random);
  const thirdWeight = random() < 0.4 ? span(0.3, 0.8) : 0;
  const mirrored = random() < 0.45;
  const twist = random() < 0.3 ? span(-1.4, 1.4) : 0;
  // 0 なら横幅の方向には変化せず、横から見た形がくっきり出る
  const across = random() < 0.45 ? 0 : span(0.3, 1);

  return ([x, y, z]) => {
    const angle = twist * y;
    const u = x * across;
    const tx = across === 0 ? 0 : u * Math.cos(angle) - z * Math.sin(angle);
    const tz = u * Math.sin(angle) + z * Math.cos(angle);
    const p: Point = [tx, y, mirrored ? Math.abs(tz) * 1.6 - 0.8 : tz];
    return join(first(p), second(p)) + thirdWeight * third(p);
  };
}

/** 種から形を作る。同じ種からは同じ形ができる。 */
export function makeLogoForm(seed: number): LogoForm {
  const random = randomFrom(seed);
  const detail = pickFrom(DETAILS, random);
  const count = 4 * detail;
  const cells = logoCells(detail);
  const score = scoreField(random);
  // 小さな乱数は同点を割るため。ときどき大きくして、ざらついた形も混ぜる
  const rough = random() < 0.25 ? 0.5 : 0.02;
  const center = (index: number, total: number): number =>
    ((index + 0.5) / total) * 2 - 1;

  const lanes: number[][] = [];
  const rest: { cell: number; depth: number; score: number }[] = [];
  cells.forEach(({ col, row }, cell) => {
    let best = { cell, depth: 0, score: -Infinity };
    for (let depth = nearestDepth(detail, col); depth < count; depth++) {
      const candidate = {
        cell,
        depth,
        score:
          score([
            center(col, count),
            center(row, 5 * detail),
            center(depth, count),
          ]) +
          random() * rough,
      };
      if (candidate.score > best.score) {
        if (best.score > -Infinity) rest.push(best);
        best = candidate;
      } else {
        rest.push(candidate);
      }
    }
    lanes.push([best.depth]);
  });

  rest.sort((a, b) => b.score - a.score);
  // 少なめに寄せる。詰まった塊ばかりだと、立方体に見えない
  const extra = Math.round(rest.length * random() ** 1.5 * 0.9);
  for (const { cell, depth } of rest.slice(0, extra)) lanes[cell]?.push(depth);
  for (const lane of lanes) lane.sort((a, b) => a - b);

  return { seed, detail, cells, lanes };
}

export function countCubes(form: LogoForm): number {
  return form.lanes.reduce((sum, lane) => sum + lane.length, 0);
}

/** どの細かさ・どの詰まり具合でも足りる、立方体の数の上限。 */
export const MAX_CUBES = logoCells(4).reduce(
  (sum, { col }) => sum + 16 - nearestDepth(4, col),
  0
);

const cellKey = (col: number, row: number): string => `${col},${row}`;

/** 見た目を変えずに、立方体を細かい立方体に分ける。 */
function lanesAt(
  form: LogoForm,
  detail: LogoDetail
): Map<string, readonly number[]> {
  const split = detail / form.detail;
  const steps = Array.from({ length: split }, (_, i) => i);
  const lanes = new Map<string, readonly number[]>();
  form.cells.forEach(({ col, row }, index) => {
    const lane = form.lanes[index] ?? [];
    const fine = lane.flatMap((depth) => steps.map((i) => depth * split + i));
    for (const i of steps) {
      for (const j of steps) {
        lanes.set(cellKey(col * split + i, row * split + j), fine);
      }
    }
  });
  return lanes;
}

/**
 * 形から形への、立方体 1 個ずつの動きを決める。
 *
 * 個数の差は、同じマスの立方体を重ねて吸収する。増えるときは重なっていたものが分かれ、減るときは
 * 重なって 1 個に見える。手前から順に対応させるので、すべっている途中で追い越さない。
 */
export function planMoves(from: LogoForm, to: LogoForm): LogoTransition {
  const detail = from.detail > to.detail ? from.detail : to.detail;
  const before = lanesAt(from, detail);
  const after = lanesAt(to, detail);
  // 斜めの波が渡るように動き出す。向きと、ばらつきは形ごとに変わる
  const random = randomFrom(to.seed ^ 0x51ed270b);
  const angle = random() * Math.PI * 2;
  const scatter = lerp(0.1, 0.6, random());

  const moves: CubeMove[] = [];
  for (const { col, row } of logoCells(detail)) {
    const starts = before.get(cellKey(col, row)) ?? [];
    const ends = after.get(cellKey(col, row)) ?? [];
    const x = (col + 0.5) / (4 * detail) - 0.5;
    const y = (row + 0.5) / (5 * detail) - 0.5;
    const wave = 0.5 + (x * Math.cos(angle) + y * Math.sin(angle)) / Math.SQRT2;
    const delay = lerp(wave, random(), scatter);
    const total = Math.max(starts.length, ends.length);
    for (let i = 0; i < total; i++) {
      const start = starts[Math.floor((i * starts.length) / total)];
      const end = ends[Math.floor((i * ends.length) / total)];
      if (start === undefined || end === undefined) continue;
      moves.push({ col, row, from: start, to: end, delay });
    }
  }
  return { detail, moves };
}

/** 組み替えの全体のうち、1 個の立方体が動いている時間の割合。残りは動き出しのずれに使う。 */
const TRAVEL = 0.62;

/** 組み替えの進み具合 (0〜1) での、立方体の奥行きの番号 (動いている間は小数)。 */
export function depthAt(move: CubeMove, progress: number): number {
  const local = (progress - move.delay * (1 - TRAVEL)) / TRAVEL;
  const k = Math.min(1, Math.max(0, local));
  return lerp(move.from, move.to, k * k * k * (k * (k * 6 - 15) + 10));
}
