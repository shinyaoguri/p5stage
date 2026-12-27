/**
 * 模型から計算した出力の絵 (#1393 / ADR 0151 決定 5・ADR 1393)。
 *
 * 計算は cast の画面、描画は受け側 (preview) が受け持つので、渡す形と検証をここに置く。
 * 受け側はステージもプロジェクタも知らず、三角形と行列だけを受け取る。
 */

import type { Rect } from "./cast-geometry";

/** ステージの座標 (x, y, z, 1) に掛ける 3 行 4 列の行列。行の順に並べる。 */
export type Matrix34 = readonly number[];

/** 続きの三角形のまとまり。投影面 1 つか、ディスプレイの画面 1 つ。 */
export interface VenuePart {
  /** 最初の頂点の番号と、頂点の数。 */
  readonly start: number;
  readonly count: number;
  /** 裏からの光を通すか。GLB だけが通す (ADR 0151 の追記 #1201)。 */
  readonly oneSided: boolean;
}

/** 模型の三角形。ステージの座標 (m) で、3 頂点ずつ並べる。 */
export interface VenueMesh {
  readonly points: Float32Array;
  readonly parts: readonly VenuePart[];
}

/** 投影面 1 つに置いた映像。 */
export interface ViewDraw {
  readonly part: number;
  /** ステージの点から、仮想キャンバスの点 (同次座標) への行列。 */
  readonly place: Matrix34;
  /** 仮想キャンバスの切り出し範囲。外は描かない。 */
  readonly source: Rect;
  /**
   * ふちのぼかし (#1458)。ステージの点 (x, y, z, 1) に掛けると、辺の上で 0、内側へ幅のぶん入った所で 1 に
   * なる 4 つずつの係数を、4 辺ぶん並べる。
   */
  readonly fade?: readonly number[];
}

/**
 * 出力の絵を模型に当てる機器。模擬投影 (#1404) と、重なりの受け持ち (#1410) に使う。
 *
 * `OutputView` の行列と違い、現場の補正を含まない (補正は絵のほうに入っていて、機器の光の向きは
 * 変わらない)。
 */
export interface CastThrow {
  /** ステージの点から、出力の全体を 0〜1 とした位置 (同次座標、左上が原点) への行列。 */
  readonly matrix: Matrix34;
  /** ステージの点の、レンズからの奥行き (m) を出す 4 つの係数。 */
  readonly depth: readonly number[];
  /** レンズの位置。ディスプレイは null で、`part` の画面に絵がそのまま出る。 */
  readonly from: readonly number[] | null;
  readonly part: number | null;
}

/** 複数の機器の光が重なる所の、受け持ちの決め方 (#1410 / ADR 1410)。 */
export interface ViewShare {
  /** `throws` の中の、この出力の番号。 */
  readonly self: number;
  /** ぼかす幅。1 で重なりの全体、0 なら境目で分ける。 */
  readonly width: number;
  readonly throws: readonly CastThrow[];
  /** `throws` と同じ並びで、その機器が映さない投影面の番号。 */
  readonly off: readonly (readonly number[])[];
}

/** 出力 1 つの見え方。 */
export interface OutputView {
  /** ステージの点から、出力の画素 (同次座標) への行列。現場の補正を含む。 */
  readonly matrix: Matrix34;
  /** ステージの点の、レンズからの奥行き (m) を出す 4 つの係数。 */
  readonly depth: readonly number[];
  /** ディスプレイなら、その画面の番号。ほかの物に遮られず、画面の中だけを出す。 */
  readonly alone: number | null;
  /** 並びが重なり順。 */
  readonly draws: readonly ViewDraw[];
  /** 何も置いていない面にも、形が分かる明るさを付ける。編集の絵だけに使い、出力窓では使わない。 */
  readonly shade?: true;
  /** 無ければ、重なる所にもそのまま映す。 */
  readonly share?: ViewShare;
}

/** 出力の数の上限。 */
export const MAX_CAST_OUTPUTS = 16;
/** 頂点の数の上限。GLB の大きさの上限 (ADR 0118) から出うる数より大きく取る。 */
export const MAX_VENUE_POINTS = 6_000_000;
export const MAX_VENUE_PARTS = 100_000;
/** 投影面に置ける映像の数の上限。 */
export const MAX_CAST_PLACEMENTS = 128;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isIndex = (value: unknown, below: number): value is number =>
  Number.isInteger(value) &&
  (value as number) >= 0 &&
  (value as number) < below;

/** 0〜1 の数か。 */
export const isRatio = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1;

function readNumbers(value: unknown, length: number): number[] | null {
  return Array.isArray(value) &&
    value.length === length &&
    value.every(Number.isFinite)
    ? (value as number[])
    : null;
}

export function parseVenueMesh(value: unknown): VenueMesh | null {
  if (!isRecord(value)) return null;
  const { points, parts } = value;
  if (
    !(points instanceof Float32Array) ||
    points.length % 9 !== 0 ||
    points.length > MAX_VENUE_POINTS * 3 ||
    !points.every(Number.isFinite) ||
    !Array.isArray(parts) ||
    parts.length > MAX_VENUE_PARTS
  )
    return null;
  const total = points.length / 3;
  const read: VenuePart[] = [];
  for (const part of parts as unknown[]) {
    if (!isRecord(part)) return null;
    const { start, count, oneSided } = part;
    if (
      !isIndex(start, total) ||
      !isIndex(count, total - start + 1) ||
      typeof oneSided !== "boolean"
    )
      return null;
    read.push({ start, count, oneSided });
  }
  return { points, parts: read };
}

export function parseCastThrow(value: unknown): CastThrow | null {
  if (!isRecord(value)) return null;
  const matrix = readNumbers(value.matrix, 12);
  const depth = readNumbers(value.depth, 4);
  const from = value.from === null ? null : readNumbers(value.from, 3);
  const { part } = value;
  // レンズか画面の、どちらか一方だけを持つ。
  if (matrix === null || depth === null || (from === null) === (part === null))
    return null;
  if (part !== null && !isIndex(part, MAX_VENUE_PARTS)) return null;
  return { matrix, depth, from, part };
}

function parseViewShare(value: unknown): ViewShare | null {
  if (!isRecord(value)) return null;
  const { self, width, throws, off } = value;
  if (
    !Array.isArray(throws) ||
    !Array.isArray(off) ||
    throws.length > MAX_CAST_OUTPUTS ||
    off.length !== throws.length ||
    !isIndex(self, throws.length) ||
    !isRatio(width)
  )
    return null;
  const read: CastThrow[] = [];
  for (const item of throws as unknown[]) {
    const thrown = parseCastThrow(item);
    if (thrown === null) return null;
    read.push(thrown);
  }
  const isParts = (parts: unknown): parts is number[] =>
    Array.isArray(parts) &&
    parts.length <= MAX_VENUE_PARTS &&
    parts.every((part) => isIndex(part, MAX_VENUE_PARTS));
  return off.every(isParts) ? { self, width, throws: read, off } : null;
}

export function parseOutputView(value: unknown): OutputView | null {
  if (!isRecord(value) || !Array.isArray(value.draws)) return null;
  const matrix = readNumbers(value.matrix, 12);
  const depth = readNumbers(value.depth, 4);
  const { alone } = value;
  if (
    matrix === null ||
    depth === null ||
    (alone !== null && !isIndex(alone, MAX_VENUE_PARTS)) ||
    value.draws.length > MAX_CAST_PLACEMENTS
  )
    return null;
  const draws: ViewDraw[] = [];
  for (const draw of value.draws as unknown[]) {
    if (!isRecord(draw) || !isRecord(draw.source)) return null;
    const place = readNumbers(draw.place, 12);
    const { x, y, width, height } = draw.source;
    const source = readNumbers([x, y, width, height], 4);
    const fade =
      draw.fade === undefined ? undefined : readNumbers(draw.fade, 16);
    if (
      place === null ||
      fade === null ||
      source === null ||
      !isIndex(draw.part, MAX_VENUE_PARTS)
    )
      return null;
    draws.push({
      part: draw.part,
      place,
      source: {
        x: source[0]!,
        y: source[1]!,
        width: source[2]!,
        height: source[3]!,
      },
      ...(fade && { fade }),
    });
  }
  const share =
    value.share === undefined ? undefined : parseViewShare(value.share);
  if (share === null) return null;
  return {
    matrix,
    depth,
    alone,
    draws,
    ...(value.shade === true && { shade: true }),
    ...(share && { share }),
  };
}
