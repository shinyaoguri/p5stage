/**
 * マッピングの設定の形 (#1225 / ADR 0151 の追記)。
 *
 * 合わせる cast の画面、合成する受け側 (preview)、保存する本体が同じ形を読むので、型と検証と
 * 上限をここに集める。持つのは座標だけで、作品もステージも指さない (ADR 0118 決定 5)。
 *
 * 座標は 2 つの空間に分かれる。どちらも画素で、左上が原点。
 *
 * - **仮想キャンバス**: 作品の座標。大きさは `windowWidth` / `windowHeight` として作品に渡る
 * - **出力**: ステージのプロジェクタかディスプレイ 1 台ぶんの画面
 */

import {
  CAST_FIT_MODES,
  DEFAULT_CAST_FIT_MODE,
  EDGE_KEYS,
  QUAD_CORNERS,
  fitRect,
  isConvexQuad,
  quadTurns,
  rectQuad,
  type CastFitMode,
  type Edges,
  type Point,
  type Quad,
  type Rect,
  type Size,
} from "./cast-geometry";
import {
  MAX_CAST_OUTPUTS,
  MAX_CAST_PLACEMENTS,
  isRatio,
  parseCastThrow,
  parseOutputView,
  type CastThrow,
  type OutputView,
} from "./cast-view";

/**
 * 設定の形の版。版 1 は保存した例が無く、読まない (ADR 0151 決定 5)。
 *
 * - 2: 出力の上に、面の四隅を手で置く
 * - 3: 版 2 に、投影面ごとの配置 (`placements`) を足した形 (ADR 1393)。配置が無ければ版 2 のままにし、
 *   前の版の画面でも開けるようにする
 */
export const CAST_MAPPING_VERSION = 2;
export const CAST_PLACED_VERSION = 3;

/** 仮想キャンバスと出力の一辺の上限。WebGL のテクスチャの大きさの、ほぼどこでも通る上限。 */
export const MAX_CAST_CANVAS_EDGE = 8192;
/** 1 つの出力の面の数の上限。 */
export const MAX_CAST_FACES = 16;
/** 1 つの出力のマスクの数の上限。 */
export const MAX_CAST_MASKS = 16;
/** マスク 1 つの頂点の数の下限と上限。 */
export const MIN_CAST_MASK_POINTS = 3;
export const MAX_CAST_MASK_POINTS = 64;
/**
 * 四隅とマスクの頂点が、出力の外へはみ出してよい幅 (出力の大きさに対する倍率)。
 * 台形補正では隅を出力の外へ出すことがある。無制限にしないのは、数値の誤りで
 * 桁違いの値が入るのを防ぐため。
 */
export const CAST_OUTPUT_OVERSHOOT = 1;

/** 面: 仮想キャンバスから切り出した範囲を、出力の上の四隅へ写す。 */
export interface CastFace {
  /** 仮想キャンバス上の切り出し範囲。 */
  readonly source: Rect;
  /** 出力の上の四隅。凸で、潰れていない。 */
  readonly quad: Quad;
  /** ふちから内側へぼかす幅 (出力の画素。#1458)。どれも 0 なら持たない。 */
  readonly fade?: Edges;
}

/** マスク: 出力の上を黒で塗る多角形の頂点。面より常に前に描く。 */
export type CastMask = readonly Point[];

/**
 * マスク 1 つの、形のほかの設定 (#1456)。形の並びはそのままに、別の並びで持つので、これを知らない前の版の
 * 画面でも同じ設定を開ける (マスクは全部効く)。
 */
export interface CastMaskMarks {
  /** 塗らずに残してある。 */
  readonly hidden?: true;
  /** 編集で動かさない。 */
  readonly locked?: true;
  /** ふちから外側へぼかす幅 (出力の画素。#1458)。 */
  readonly blur?: number;
}

/**
 * 出力 1 つの明るさと色 (#1454 / ADR 1454)。機種や使用時間の違う機器を、映す側でそろえる。どれも作品の色に
 * 対する倍率で、1 ならそのまま。
 */
export interface CastColor {
  readonly brightness: number;
  /** 中間の灰色を真ん中にした、明るい所と暗い所の開き。 */
  readonly contrast: number;
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

export const CAST_COLOR_KEYS = [
  "brightness",
  "contrast",
  "red",
  "green",
  "blue",
] as const satisfies readonly (keyof CastColor)[];

export const PLAIN_CAST_COLOR: CastColor = {
  brightness: 1,
  contrast: 1,
  red: 1,
  green: 1,
  blue: 1,
};
export const MAX_CAST_COLOR = 2;

/** 出力の識別子の長さの上限。 */
const MAX_OUTPUT_CODE = 100;
/** 投影面の識別子の長さの上限。立体の識別子に、面の名前が付く。 */
const MAX_SURFACE_CODE = 120;
/** 出力 1 つに、映さないと決められる投影面の数の上限。 */
export const MAX_CAST_OFF = 512;

/** 出力 1 つぶんの合わせ込み。 */
export interface CastOutput {
  /**
   * ステージの、どの機器か (ADR 1149)。機器を足し引きして並びが変わっても、同じ機器の形を選び直す。
   * 無いのは、ステージを選んでいないときと、識別子を持たない前の形。
   */
  readonly code?: string;
  readonly size: Size;
  /** 並びが重なり順 (後ろほど前に描く)。 */
  readonly faces: readonly CastFace[];
  readonly masks: readonly CastMask[];
  /** `masks` と同じ並び。どのマスクにも設定が無ければ持たない。 */
  readonly maskMarks?: readonly CastMaskMarks[];
  /** 現場のずれを直す、出力の四隅の行き先。模型から計算した絵にだけ効く。 */
  readonly correction?: Quad;
  /** この出力からは映さない投影面の識別子 (ADR 1410)。模型に無い面を指していてもよい。 */
  readonly off?: readonly string[];
  /** 明るさと色。どれも 1 なら持たない。 */
  readonly color?: CastColor;
}

/**
 * 投影面 1 つへの配置 (ADR 1393)。作品の範囲と、面の上の置き場所を別々に持つ。
 */
export interface CastPlacement {
  /** ステージの投影面の識別子。模型に無い面を指していてもよい (映さない)。 */
  readonly surface: string;
  /** 仮想キャンバス上の切り出し範囲。 */
  readonly source: Rect;
  /** 面の上の四隅。面の中央が原点で、右と下へ数える。長さは m。 */
  readonly area: Quad;
  /** 映さずに残してある (#1427)。 */
  readonly hidden?: true;
  /** 編集で動かさない (#1427)。映り方には関わらない。 */
  readonly locked?: true;
  /** ふちから内側へぼかす幅 (m。#1458)。どれも 0 なら持たない。 */
  readonly fade?: Edges;
}

/** マッピングの設定。 */
export interface CastMapping {
  readonly version: typeof CAST_MAPPING_VERSION | typeof CAST_PLACED_VERSION;
  readonly canvas: Size;
  /** 作品のキャンバスが仮想キャンバスと違う大きさのときの合わせ方 (ADR 0119 決定 4)。 */
  readonly fit: CastFitMode;
  /** ステージの出力と同じ並び。 */
  readonly outputs: readonly CastOutput[];
  /** あれば、出力の絵は模型から計算し、出力の `faces` は使わない。並びが重なり順。 */
  readonly placements?: readonly CastPlacement[];
  /** プロジェクタの光が重なる所の分け方 (ADR 1410)。無ければ、どの機器もそのまま映す。 */
  readonly blend?: CastBlend;
}

export interface CastBlend {
  /** ぼかして入れ替わる幅。1 で重なりの全体、0 なら境目で分ける。 */
  readonly width: number;
}

/**
 * 投影を合わせるためのテストパターン (#1453)。
 *
 * `white` 明るさのむら / `grid` ゆがみとピント / `bars` 色と階調 / `motion` 描画の欠けと出力どうしの遅れ
 */
export const CAST_PATTERNS = ["white", "grid", "bars", "motion"] as const;
export type CastPattern = (typeof CAST_PATTERNS)[number];

/** 確認のために、保存せずに映すもの (#1453)。 */
export interface CastTest {
  /** 作品の代わりに映す柄。 */
  readonly pattern?: CastPattern;
  /** 面の枠線と中央の十字を、作品に重ねる。 */
  readonly marks?: true;
}

/** 受け側 1 つに渡す分。 */
export interface OutputLayout extends CastTest {
  readonly canvas: Size;
  readonly fit: CastFitMode;
  readonly output: CastOutput;
  /** 模型から計算した見え方。あれば `faces` の代わりに描く。 */
  readonly view?: OutputView;
  /** 模擬投影で模型に当てる、出力ごとの絵 (#1404)。`view` のある編集の絵だけに使う。 */
  readonly beams?: readonly CastBeam[];
}

/** 出力 1 つの最終の絵と、それを当てる機器。 */
export interface CastBeam {
  /** 出力窓に渡すのと同じ並び。 */
  readonly layout: OutputLayout;
  readonly throw: CastThrow;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 個数を先に確かめてから、並びを読む。1 つでも読めなければ null。 */
function readList<T>(
  value: unknown,
  min: number,
  max: number,
  read: (item: unknown) => T | null
): T[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    return null;
  }
  const items: T[] = [];
  for (const raw of value as unknown[]) {
    const item = read(raw);
    if (item === null) return null;
    items.push(item);
  }
  return items;
}

function readSize(value: unknown): Size | null {
  if (!isRecord(value)) return null;
  const { width, height } = value;
  const valid = (edge: unknown): edge is number =>
    Number.isInteger(edge) &&
    (edge as number) >= 1 &&
    (edge as number) <= MAX_CAST_CANVAS_EDGE;
  return valid(width) && valid(height) ? { width, height } : null;
}

function readFit(value: unknown): CastFitMode | null {
  return CAST_FIT_MODES.find((mode) => mode === value) ?? null;
}

/** 出力の上の点。はみ出しが許す幅を越えたら null。 */
function readPoint(value: unknown, output: Size): Point | null {
  if (!isRecord(value)) return null;
  const { x, y } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  const within = (at: number, edge: number): boolean =>
    at >= -edge * CAST_OUTPUT_OVERSHOOT &&
    at <= edge * (1 + CAST_OUTPUT_OVERSHOOT);
  return within(x, output.width) && within(y, output.height) ? { x, y } : null;
}

/** 映像を映せる四隅か。凸で、どの隅でも 1 画素ぶんの広がりがある。 */
function isUsableQuad(quad: Quad): boolean {
  return (
    isConvexQuad(quad) && quadTurns(quad).every((turn) => Math.abs(turn) >= 1)
  );
}

function readQuad(value: unknown, output: Size): Quad | null {
  if (!isRecord(value)) return null;
  const quad: Partial<Record<(typeof QUAD_CORNERS)[number], Point>> = {};
  for (const corner of QUAD_CORNERS) {
    const point = readPoint(value[corner], output);
    if (point === null) return null;
    quad[corner] = point;
  }
  return isUsableQuad(quad as Quad) ? (quad as Quad) : null;
}

/** 切り出し範囲。仮想キャンバスの中に収まり、1 画素以上ある。 */
function readSource(value: unknown, canvas: Size): Rect | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  return isFiniteNumber(x) &&
    isFiniteNumber(y) &&
    isFiniteNumber(width) &&
    isFiniteNumber(height) &&
    x >= 0 &&
    y >= 0 &&
    width >= 1 &&
    height >= 1 &&
    x + width <= canvas.width &&
    y + height <= canvas.height
    ? { x, y, width, height }
    : null;
}

/** 0 以上 `max` 以下の幅。 */
const isWidth = (value: unknown, max: number): value is number =>
  isFiniteNumber(value) && value >= 0 && value <= max;

/** 辺ごとのぼかす幅。無ければ、どれも 0 とみなす。 */
function readFade(value: unknown, max: number): Edges | null {
  if (value === undefined) return { top: 0, right: 0, bottom: 0, left: 0 };
  if (!isRecord(value)) return null;
  const { top, right, bottom, left } = value;
  return isWidth(top, max) &&
    isWidth(right, max) &&
    isWidth(bottom, max) &&
    isWidth(left, max)
    ? { top, right, bottom, left }
    : null;
}

const withFade = (fade: Edges): { fade?: Edges } =>
  EDGE_KEYS.some((key) => fade[key] > 0) ? { fade } : {};

/** 面の上の座標の上限 (m)。 */
const MAX_AREA = 10_000;
/** 面の上の四隅で認める、最も小さい曲がり (m²)。1 mm 四方。 */
const MIN_AREA_TURN = 1e-6;

const isSurfaceCode = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= MAX_SURFACE_CODE;

/** 面への配置 1 つを読む。保存できない形なら null。 */
export function parseCastPlacement(
  value: unknown,
  canvas: Size
): CastPlacement | null {
  if (!isRecord(value) || !isRecord(value.area)) return null;
  const { surface, hidden, locked } = value;
  const source = readSource(value.source, canvas);
  const fade = readFade(value.fade, MAX_AREA);
  if (source === null || fade === null || !isSurfaceCode(surface)) return null;
  for (const mark of [hidden, locked])
    if (mark !== undefined && mark !== true) return null;
  const area: Partial<Record<(typeof QUAD_CORNERS)[number], Point>> = {};
  for (const corner of QUAD_CORNERS) {
    const point = value.area[corner];
    if (!isRecord(point)) return null;
    const { x, y } = point;
    if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
    if (Math.max(Math.abs(x), Math.abs(y)) > MAX_AREA) return null;
    area[corner] = { x, y };
  }
  const quad = area as Quad;
  return isConvexQuad(quad) &&
    quadTurns(quad).every((turn) => Math.abs(turn) >= MIN_AREA_TURN)
    ? {
        surface,
        source,
        area: quad,
        ...(hidden === true && { hidden }),
        ...(locked === true && { locked }),
        ...withFade(fade),
      }
    : null;
}

function readMaskMarks(value: unknown): CastMaskMarks | null {
  if (!isRecord(value)) return null;
  const { hidden, locked, blur = 0 } = value;
  for (const mark of [hidden, locked])
    if (mark !== undefined && mark !== true) return null;
  if (!isWidth(blur, MAX_CAST_CANVAS_EDGE)) return null;
  return {
    ...(hidden === true && { hidden }),
    ...(locked === true && { locked }),
    ...(blur > 0 && { blur }),
  };
}

function readColor(value: unknown): CastColor | null {
  if (!isRecord(value)) return null;
  const color: Partial<Record<keyof CastColor, number>> = {};
  for (const key of CAST_COLOR_KEYS) {
    const ratio = value[key];
    if (!isFiniteNumber(ratio) || ratio < 0 || ratio > MAX_CAST_COLOR)
      return null;
    color[key] = ratio;
  }
  return color as CastColor;
}

function readOutput(value: unknown, canvas: Size): CastOutput | null {
  if (!isRecord(value)) return null;
  const size = readSize(value.size);
  if (size === null) return null;
  const faces = readList(value.faces, 1, MAX_CAST_FACES, (item) => {
    if (!isRecord(item)) return null;
    const source = readSource(item.source, canvas);
    const quad = readQuad(item.quad, size);
    const fade = readFade(item.fade, MAX_CAST_CANVAS_EDGE);
    return source === null || quad === null || fade === null
      ? null
      : { source, quad, ...withFade(fade) };
  });
  const masks = readList(value.masks, 0, MAX_CAST_MASKS, (item) =>
    readList(item, MIN_CAST_MASK_POINTS, MAX_CAST_MASK_POINTS, (point) =>
      readPoint(point, size)
    )
  );
  const maskMarks =
    value.maskMarks === undefined
      ? undefined
      : readList(
          value.maskMarks,
          masks?.length ?? 0,
          masks?.length ?? 0,
          readMaskMarks
        );
  const { code } = value;
  if (
    code !== undefined &&
    (typeof code !== "string" || code === "" || code.length > MAX_OUTPUT_CODE)
  )
    return null;
  const correction =
    value.correction === undefined
      ? undefined
      : readQuad(value.correction, size);
  const off =
    value.off === undefined
      ? undefined
      : readList(value.off, 0, MAX_CAST_OFF, (item) =>
          isSurfaceCode(item) ? item : null
        );
  const color = value.color === undefined ? undefined : readColor(value.color);
  return faces === null ||
    masks === null ||
    maskMarks === null ||
    color === null ||
    correction === null ||
    off === null
    ? null
    : {
        ...(code !== undefined && { code }),
        size,
        faces,
        masks,
        ...(maskMarks?.some((marks) => Object.keys(marks).length > 0) && {
          maskMarks,
        }),
        ...(correction !== undefined && { correction }),
        ...(off !== undefined && { off }),
        ...(color &&
          CAST_COLOR_KEYS.some((key) => color[key] !== 1) && { color }),
      };
}

/** 設定を検証して読む。知らない版・範囲の外・映せない四隅があれば null。 */
export function parseCastMapping(value: unknown): CastMapping | null {
  if (!isRecord(value)) return null;
  const { version } = value;
  if (version !== CAST_MAPPING_VERSION && version !== CAST_PLACED_VERSION)
    return null;
  const canvas = readSize(value.canvas);
  const fit = readFit(value.fit);
  if (canvas === null || fit === null) return null;
  const outputs = readList(value.outputs, 1, MAX_CAST_OUTPUTS, (item) =>
    readOutput(item, canvas)
  );
  if (outputs === null) return null;
  if (value.placements === undefined)
    return version === CAST_MAPPING_VERSION
      ? { version, canvas, fit, outputs }
      : null;
  const placements = readList(
    value.placements,
    0,
    MAX_CAST_PLACEMENTS,
    (item) => parseCastPlacement(item, canvas)
  );
  const { blend } = value;
  if (blend !== undefined && (!isRecord(blend) || !isRatio(blend.width)))
    return null;
  return placements === null
    ? null
    : {
        version: CAST_PLACED_VERSION,
        canvas,
        fit,
        outputs,
        placements,
        ...(blend !== undefined && { blend: { width: blend.width as number } }),
      };
}

/** 受け側に渡った分を検証して読む。基準は {@link parseCastMapping} と同じ。 */
export function parseOutputLayout(value: unknown): OutputLayout | null {
  if (!isRecord(value)) return null;
  const canvas = readSize(value.canvas);
  const fit = readFit(value.fit);
  if (canvas === null || fit === null) return null;
  const output = readOutput(value.output, canvas);
  if (output === null) return null;
  // 知らない柄は、映さないだけにする。
  const pattern = CAST_PATTERNS.find((name) => name === value.pattern);
  const layout = {
    canvas,
    fit,
    output,
    ...(pattern && { pattern }),
    ...(value.marks === true && { marks: true as const }),
  };
  if (value.view === undefined) return layout;
  const view = parseOutputView(value.view);
  if (view === null) return null;
  if (value.beams === undefined) return { ...layout, view };
  const beams = readList(value.beams, 0, MAX_CAST_OUTPUTS, readBeam);
  return beams === null ? null : { ...layout, view, beams };
}

function readBeam(value: unknown): CastBeam | null {
  if (!isRecord(value) || !isRecord(value.layout)) return null;
  // 当てる絵の中で、さらに模擬投影はしない。
  if (value.layout.beams !== undefined) return null;
  const layout = parseOutputLayout(value.layout);
  const thrown = parseCastThrow(value.throw);
  return layout === null || thrown === null ? null : { layout, throw: thrown };
}

/** 合わせ込む前の出力。仮想キャンバスの全体を、縦横比を保って 1 面に収める。 */
export function defaultCastOutput(size: Size, canvas: Size): CastOutput {
  return {
    size,
    faces: [
      {
        source: { x: 0, y: 0, ...canvas },
        quad: rectQuad(fitRect(canvas, size, "contain")),
      },
    ],
    masks: [],
  };
}

/** 新しく作るときの設定。どの出力にも同じ映像の全体を映す。 */
export function defaultCastMapping(
  canvas: Size,
  sizes: readonly Size[]
): CastMapping {
  return {
    version: CAST_MAPPING_VERSION,
    canvas,
    fit: DEFAULT_CAST_FIT_MODE,
    outputs: sizes.map((size) => defaultCastOutput(size, canvas)),
  };
}
