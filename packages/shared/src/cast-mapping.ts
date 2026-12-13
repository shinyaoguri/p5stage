/**
 * マッピングの設定の形 (#673 / ADR 0118 決定 5・ADR 0119 決定 3・4)。
 *
 * マッピングの設定は作品から独立していて、1 つのステージに紐づき、p5stage の側 (D1) に
 * 置く。持つのは座標と参照だけで、作品のコードや画像は持たず、作品も指さない。保存する
 * 本体 (API)、合わせる cast の画面、合成する主の窓 (preview) が同じ形を読むので、型と
 * 検証と上限をここに集める。
 *
 * 座標は 2 つの空間に分かれる。
 *
 * - **仮想キャンバス**: 作品の座標。大きさは `windowWidth` / `windowHeight` として作品に
 *   渡す (ADR 0119 決定 4)。面の切り出し範囲はこの座標で持つ
 * - **出力**: ステージの出力 (プロジェクタ 1 台ぶんの画面) の画素。面の四隅とマスクは、
 *   どの出力の上かを番号で持ち、その出力の画素で持つ
 *
 * 面の数と切り出し範囲は**作品との約束** (作品がどこに何を描けばどの面に出るか)、出力の
 * 番号・四隅・マスクは**現場の合わせ込み** (作品から見えない)。約束を変えたら約束の版を
 * 進め、合わせ込みは自由に追従させる (ADR 0119 決定 4)。
 */

import {
  CAST_FIT_MODES,
  DEFAULT_CAST_FIT_MODE,
  QUAD_CORNERS,
  isConvexQuad,
  type CastFitMode,
  type Point,
  type Quad,
  type Rect,
  type Size,
} from "./cast-geometry";

/** 設定の形の版。形を変えたら上げる (読めない版は読めないと伝える)。 */
export const CAST_MAPPING_VERSION = 1;

/** 仮想キャンバスの一辺の上限 (px)。WebGL のテクスチャの大きさの、ほぼどこでも通る上限。 */
export const MAX_CAST_CANVAS_EDGE = 8192;
/** 面の数の上限。 */
export const MAX_CAST_SURFACES = 16;
/** マスクの数の上限。 */
export const MAX_CAST_MASKS = 16;
/** マスク 1 つの頂点の数の上限。 */
export const MAX_CAST_MASK_POINTS = 64;
/** 面とマスクの ID の形。画面の中で選ぶための名札で、ほかと照らし合わせはしない。 */
export const CAST_ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
/**
 * 四隅とマスクの頂点が、出力の外へはみ出してよい幅 (出力の大きさに対する倍率)。
 * 台形補正では隅を出力の外へ出すことがある。無制限にしないのは、数値の誤りで
 * 桁違いの値が保存されるのを防ぐため。
 */
export const CAST_OUTPUT_OVERSHOOT = 1;

/** 面: 仮想キャンバスから切り出した範囲を、ある出力の上の四隅へ写す。 */
export interface CastSurface {
  readonly id: string;
  /** 作品との約束: 仮想キャンバス上の切り出し範囲 (px)。仮想キャンバスの外は黒 */
  readonly source: Rect;
  /** 現場の合わせ込み: 映す出力の番号 (ステージの出力の並びで 0 始まり) */
  readonly output: number;
  /** 現場の合わせ込み: 出力上の四隅 (出力の px)。凸 */
  readonly quad: Quad;
}

/** マスク: ある出力の上を黒で塗る多角形。面より常に前に描く。 */
export interface CastMask {
  readonly id: string;
  readonly output: number;
  /** 出力の px。3 頂点以上 */
  readonly points: readonly Point[];
}

/** マッピングの設定。 */
export interface CastMappingConfig {
  readonly version: typeof CAST_MAPPING_VERSION;
  /** 仮想キャンバスの大きさ (px)。作品に `windowWidth` / `windowHeight` として渡す */
  readonly canvas: Size;
  /** 作品のキャンバスが仮想キャンバスと違う大きさのときの合わせ方 */
  readonly fit: CastFitMode;
  /** 面。並びが重なり順 (後ろほど前に描く) */
  readonly surfaces: readonly CastSurface[];
  readonly masks: readonly CastMask[];
}

/** 設定を読むのに要る、ステージの投影に効く部分 (ADR 0118 決定 3) のうち出力だけ。 */
export interface CastStageOutputs {
  /** 出力の並び。各出力の解像度 (px) */
  readonly outputs: readonly Size[];
}

export type CastMappingResult =
  | { readonly ok: true; readonly config: CastMappingConfig }
  | { readonly ok: false; readonly message: string };

function invalid(message: string): CastMappingResult {
  return { ok: false, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function readPoint(value: unknown): Point | null {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  return isFiniteNumber(x) && isFiniteNumber(y) ? { x, y } : null;
}

function readOutput(value: unknown, count: number): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < count
    ? value
    : null;
}

/** 出力の外へのはみ出しが許す幅に収まるか。 */
function withinOutput(point: Point, output: Size): boolean {
  const mx = output.width * CAST_OUTPUT_OVERSHOOT;
  const my = output.height * CAST_OUTPUT_OVERSHOOT;
  return (
    point.x >= -mx &&
    point.x <= output.width + mx &&
    point.y >= -my &&
    point.y <= output.height + my
  );
}

/** id を読む。不正か重なっていれば空文字。 */
function readId(value: unknown, seen: Set<string>): string {
  if (typeof value !== "string" || !CAST_ITEM_ID_PATTERN.test(value)) {
    return "";
  }
  if (seen.has(value)) return "";
  seen.add(value);
  return value;
}

function readSurface(
  value: unknown,
  index: number,
  stage: CastStageOutputs,
  seen: Set<string>
): CastSurface | string {
  const where = `面 ${index + 1}`;
  if (!isRecord(value)) return `${where}: オブジェクトではありません`;

  const id = readId(value.id, seen);
  if (id === "") return `${where}: id が不正か、ほかと重なっています`;

  const source = value.source;
  if (
    !isRecord(source) ||
    !isFiniteNumber(source.x) ||
    !isFiniteNumber(source.y) ||
    !isFiniteNumber(source.width) ||
    !isFiniteNumber(source.height) ||
    source.width <= 0 ||
    source.height <= 0
  ) {
    return `${where}: 切り出し範囲が不正です`;
  }

  const output = readOutput(value.output, stage.outputs.length);
  if (output === null)
    return `${where}: 出力の番号がステージの出力にありません`;
  const size = stage.outputs[output] as Size;

  const rawQuad = value.quad;
  if (!isRecord(rawQuad)) return `${where}: 四隅がありません`;
  const corners: Partial<Record<(typeof QUAD_CORNERS)[number], Point>> = {};
  for (const corner of QUAD_CORNERS) {
    const point = readPoint(rawQuad[corner]);
    if (point === null) return `${where}: 四隅の座標が不正です`;
    if (!withinOutput(point, size)) {
      return `${where}: 四隅が出力から離れすぎています`;
    }
    corners[corner] = point;
  }
  const quad = corners as Quad;
  if (!isConvexQuad(quad)) return `${where}: 四隅が凸の四角形になっていません`;

  return {
    id,
    source: {
      x: source.x,
      y: source.y,
      width: source.width,
      height: source.height,
    },
    output,
    quad,
  };
}

function readMask(
  value: unknown,
  index: number,
  stage: CastStageOutputs,
  seen: Set<string>
): CastMask | string {
  const where = `マスク ${index + 1}`;
  if (!isRecord(value)) return `${where}: オブジェクトではありません`;

  const id = readId(value.id, seen);
  if (id === "") return `${where}: id が不正か、ほかと重なっています`;

  const output = readOutput(value.output, stage.outputs.length);
  if (output === null)
    return `${where}: 出力の番号がステージの出力にありません`;
  const size = stage.outputs[output] as Size;

  const rawPoints = value.points;
  if (
    !Array.isArray(rawPoints) ||
    rawPoints.length < 3 ||
    rawPoints.length > MAX_CAST_MASK_POINTS
  ) {
    return `${where}: 頂点は 3〜${MAX_CAST_MASK_POINTS} 個です`;
  }
  const points: Point[] = [];
  for (const raw of rawPoints) {
    const point = readPoint(raw);
    if (point === null) return `${where}: 頂点の座標が不正です`;
    if (!withinOutput(point, size)) {
      return `${where}: 頂点が出力から離れすぎています`;
    }
    points.push(point);
  }
  return { id, output, points };
}

/**
 * マッピングの設定を検証して読む。保存する前 (本体の API) と、読み込んだ後 (cast の画面・
 * 主の窓) の両方で使う。ステージの出力と照らし合わせるので、ステージの版が進んで出力が
 * 減ったときは、ここで読めなくなる (合わせ直しが要る)。
 */
export function parseCastMappingConfig(
  data: unknown,
  stage: CastStageOutputs
): CastMappingResult {
  if (!isRecord(data)) return invalid("オブジェクトではありません");

  if (data.version !== CAST_MAPPING_VERSION) {
    return isFiniteNumber(data.version) && data.version > CAST_MAPPING_VERSION
      ? invalid(
          `新しい形式です (version ${data.version})。p5stage の更新をお待ちください`
        )
      : invalid("version が不正です");
  }

  const canvas = data.canvas;
  if (
    !isRecord(canvas) ||
    !Number.isInteger(canvas.width) ||
    !Number.isInteger(canvas.height) ||
    (canvas.width as number) < 1 ||
    (canvas.height as number) < 1 ||
    (canvas.width as number) > MAX_CAST_CANVAS_EDGE ||
    (canvas.height as number) > MAX_CAST_CANVAS_EDGE
  ) {
    return invalid(
      `仮想キャンバスの大きさは 1〜${MAX_CAST_CANVAS_EDGE} px の整数です`
    );
  }

  const fit = data.fit;
  if (
    typeof fit !== "string" ||
    !(CAST_FIT_MODES as readonly string[]).includes(fit)
  ) {
    return invalid("合わせ方が不正です");
  }

  if (stage.outputs.length === 0) {
    return invalid("ステージに出力がありません");
  }

  const seen = new Set<string>();

  const rawSurfaces = data.surfaces;
  if (
    !Array.isArray(rawSurfaces) ||
    rawSurfaces.length < 1 ||
    rawSurfaces.length > MAX_CAST_SURFACES
  ) {
    return invalid(`面は 1〜${MAX_CAST_SURFACES} 個です`);
  }
  const surfaces: CastSurface[] = [];
  for (const [index, raw] of rawSurfaces.entries()) {
    const surface = readSurface(raw, index, stage, seen);
    if (typeof surface === "string") return invalid(surface);
    surfaces.push(surface);
  }

  const rawMasks = data.masks;
  if (!Array.isArray(rawMasks) || rawMasks.length > MAX_CAST_MASKS) {
    return invalid(`マスクは 0〜${MAX_CAST_MASKS} 個です`);
  }
  const masks: CastMask[] = [];
  for (const [index, raw] of rawMasks.entries()) {
    const mask = readMask(raw, index, stage, seen);
    if (typeof mask === "string") return invalid(mask);
    masks.push(mask);
  }

  return {
    ok: true,
    config: {
      version: CAST_MAPPING_VERSION,
      canvas: {
        width: canvas.width as number,
        height: canvas.height as number,
      },
      fit: fit as CastFitMode,
      surfaces,
      masks,
    },
  };
}

/**
 * ステージに新しくマッピングを作るときの既定値。出力ごとに 1 面を置き、仮想キャンバスは
 * 出力を左から横に並べた大きさにする。各面は仮想キャンバスの自分の出力の範囲を切り出し、
 * その出力の全面に映す (合わせ込む前の、出力をそのまま並べた形)。
 *
 * @throws {RangeError} 出力が無い・多すぎる・並べた大きさが仮想キャンバスの上限を越える
 */
export function defaultCastMappingConfig(
  stage: CastStageOutputs
): CastMappingConfig {
  const { outputs } = stage;
  if (outputs.length === 0 || outputs.length > MAX_CAST_SURFACES) {
    throw new RangeError(`出力は 1〜${MAX_CAST_SURFACES} 個です`);
  }
  const width = outputs.reduce((sum, o) => sum + o.width, 0);
  const height = Math.max(...outputs.map((o) => o.height));
  if (width > MAX_CAST_CANVAS_EDGE || height > MAX_CAST_CANVAS_EDGE) {
    throw new RangeError(
      `出力を並べた大きさが ${MAX_CAST_CANVAS_EDGE} px を越えます`
    );
  }

  let left = 0;
  const surfaces = outputs.map((o, output): CastSurface => {
    const surface: CastSurface = {
      id: `surface-${output + 1}`,
      source: { x: left, y: 0, width: o.width, height: o.height },
      output,
      quad: {
        topLeft: { x: 0, y: 0 },
        topRight: { x: o.width, y: 0 },
        bottomRight: { x: o.width, y: o.height },
        bottomLeft: { x: 0, y: o.height },
      },
    };
    left += o.width;
    return surface;
  });

  return {
    version: CAST_MAPPING_VERSION,
    canvas: { width, height },
    fit: DEFAULT_CAST_FIT_MODE,
    surfaces,
    masks: [],
  };
}

/**
 * 作品との約束 (ADR 0119 決定 4): 面ごとの切り出し範囲の並びと、それを測る仮想キャンバスの
 * 大きさ。切り出し範囲は仮想キャンバスの座標なので、仮想キャンバスの大きさが変わると、
 * 範囲の数字が同じでも作品の絵のどこが面に出るかが変わる (作品は `windowWidth` に合わせて
 * 描くため)。そこで大きさも約束に含める。
 */
export interface CastMappingContract {
  readonly canvas: Size;
  readonly sources: readonly Rect[];
}

/**
 * 設定から作品との約束の部分だけを取り出す。保存の前後でこれが変わったら約束の版を進め、
 * 参照する演目・行に「古い約束に合わせてある」印を付ける (印は後の段で入れる)。
 * 出力の番号・四隅・マスク・合わせ方・面の id は約束に入らない。
 */
export function castMappingContract(
  config: CastMappingConfig
): CastMappingContract {
  return {
    canvas: { width: config.canvas.width, height: config.canvas.height },
    sources: config.surfaces.map(({ source }) => ({
      x: source.x,
      y: source.y,
      width: source.width,
      height: source.height,
    })),
  };
}

/** 2 つの約束が同じか。 */
export function sameCastMappingContract(
  a: CastMappingContract,
  b: CastMappingContract
): boolean {
  return (
    a.canvas.width === b.canvas.width &&
    a.canvas.height === b.canvas.height &&
    a.sources.length === b.sources.length &&
    a.sources.every((s, i) => {
      const t = b.sources[i] as Rect;
      return (
        s.x === t.x &&
        s.y === t.y &&
        s.width === t.width &&
        s.height === t.height
      );
    })
  );
}
