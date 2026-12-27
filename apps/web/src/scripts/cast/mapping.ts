/**
 * マッピングの編集 (#1225)。何を選んでいて、どう変わるかだけを受け持ち、DOM には触れない。
 *
 * 変えた結果は必ず `parseCastMapping` を通し、読めない形 (潰れた四隅・範囲の外・上限を越えた数) に
 * なる変更は無かったことにする。なので、持っている設定はいつでも映せる。
 */

import {
  CAST_OUTPUT_OVERSHOOT,
  MIN_CAST_MASK_POINTS,
  QUAD_CORNERS,
  constrainQuadCorner,
  defaultCastMapping,
  defaultCastOutput,
  parseCastMapping,
  rectQuad,
  type CastFace,
  type CastFitMode,
  type CastMapping,
  type CastMask,
  type CastOutput,
  type OutputLayout,
  type Point,
  type Rect,
  type OutputView,
  type Size,
} from "@p5stage/shared";

import { outputView, type Venue } from "../../lib/stages/venue-view";

/** 映す先。`code` はステージの機器の識別子で、ステージを選んでいなければ無い。 */
export interface OutputTarget extends Size {
  readonly code?: string;
}

/** 選んでいるもの。`point` は面なら隅、マスクなら頂点の番号。 */
export interface MappingSelection {
  readonly output: number;
  readonly kind: "face" | "mask";
  readonly index: number;
  readonly point: number;
}

/** 何も映さない見え方。配置はあるのに計算できないとき、合わせる前の絵を会場に出さない。 */
const DARK: OutputView = {
  matrix: Array(12).fill(0),
  depth: Array(4).fill(0),
  alone: null,
  draws: [],
};

const FIRST_FACE = { kind: "face", index: 0, point: 0 } as const;

/** 足した面とマスクを置く、出力の中央の矩形。`ratio` は出力に対する大きさ。 */
function centered({ width, height }: Size, ratio: number): Rect {
  const w = Math.round(width * ratio);
  const h = Math.round(height * ratio);
  return {
    x: Math.round((width - w) / 2),
    y: Math.round((height - h) / 2),
    width: w,
    height: h,
  };
}

function rectPoints(rect: Rect): Point[] {
  const quad = rectQuad(rect);
  return QUAD_CORNERS.map((corner) => quad[corner]);
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const replaced = <T>(list: readonly T[], index: number, item: T): T[] =>
  list.map((current, at) => (at === index ? item : current));

const without = <T>(list: readonly T[], index: number): T[] =>
  list.filter((_, at) => at !== index);

export class MappingEditor {
  readonly #onChange: () => void;
  #mapping: CastMapping;
  #venue: Venue | null = null;
  #selection: MappingSelection = { output: 0, ...FIRST_FACE };

  constructor(canvas: Size, sizes: readonly Size[], onChange: () => void) {
    this.#mapping = defaultCastMapping(canvas, sizes);
    this.#onChange = onChange;
  }

  get mapping(): CastMapping {
    return this.#mapping;
  }

  get selection(): MappingSelection {
    return this.#selection;
  }

  /** 選んでいる出力。 */
  get output(): CastOutput {
    return this.#mapping.outputs[this.#selection.output]!;
  }

  /** 選んでいる面。マスクを選んでいれば null。 */
  get face(): CastFace | null {
    const { kind, index } = this.#selection;
    return kind === "face" ? this.output.faces[index]! : null;
  }

  /** 選んでいるマスク。面を選んでいれば null。 */
  get mask(): CastMask | null {
    const { kind, index } = this.#selection;
    return kind === "mask" ? this.output.masks[index]! : null;
  }

  /** 選んでいるものの、動かせる点。 */
  get points(): readonly Point[] {
    const { face } = this;
    return face === null
      ? this.mask!
      : QUAD_CORNERS.map((corner) => face.quad[corner]);
  }

  /** 出力 1 つの受け側に渡す分。 */
  layout(output: number): OutputLayout {
    const { canvas, fit, outputs } = this.#mapping;
    const layout = { canvas, fit, output: outputs[output]! };
    if (this.#mapping.placements === undefined) return layout;
    const view = this.#venue && outputView(this.#venue, this.#mapping, output);
    return { ...layout, view: view ?? DARK };
  }

  /** ステージの模型。面ごとの配置があるときだけ要る。読み込むまでは null。 */
  get venue(): Venue | null {
    return this.#venue;
  }

  setVenue(venue: Venue): void {
    this.#venue = venue;
    this.#onChange();
  }

  /** 出力を、開いたステージの出力に合わせる。大きさの同じ出力は、合わせた形を残す。 */
  setOutputs(targets: readonly OutputTarget[]): void {
    this.#fitTo(this.#mapping, targets);
  }

  /** 保存した設定を開く。今の出力と大きさの違う出力は、合わせる前の形にする。その数を返す。 */
  open(saved: CastMapping): number {
    return this.#fitTo(
      saved,
      this.#mapping.outputs.map(({ size, code }) => ({ ...size, code }))
    );
  }

  #fitTo(mapping: CastMapping, targets: readonly OutputTarget[]): number {
    let reset = 0;
    // 識別子を持たない前の形は、並び順で対応させる。
    const coded = mapping.outputs.some(({ code }) => code !== undefined);
    const outputs = targets.map(({ width, height, code }, index) => {
      const current =
        coded && code !== undefined
          ? mapping.outputs.find((output) => output.code === code)
          : mapping.outputs[index];
      const same =
        current?.size.width === width && current.size.height === height;
      if (!same) reset += 1;
      return {
        ...(same
          ? current
          : defaultCastOutput({ width, height }, mapping.canvas)),
        code,
      };
    });
    this.#commit({ ...mapping, outputs }, { output: 0, ...FIRST_FACE });
    return reset;
  }

  selectOutput(output: number): void {
    if (this.#mapping.outputs[output] === undefined) return;
    this.#select({ output, ...FIRST_FACE });
  }

  selectItem(kind: MappingSelection["kind"], index: number): void {
    const list = kind === "face" ? this.output.faces : this.output.masks;
    if (list[index] === undefined) return;
    this.#select({ ...this.#selection, kind, index, point: 0 });
  }

  selectPoint(point: number): void {
    if (this.points[point] === undefined) return;
    this.#select({ ...this.#selection, point });
  }

  setFit(fit: CastFitMode): void {
    this.#commit({ fit });
  }

  addFace(): void {
    const { canvas } = this.#mapping;
    const { size, faces } = this.output;
    const face: CastFace = {
      source: { x: 0, y: 0, ...canvas },
      quad: rectQuad(centered(size, 0.5)),
    };
    this.#change(
      { faces: [...faces, face] },
      { kind: "face", index: faces.length, point: 0 }
    );
  }

  addMask(): void {
    const { size, masks } = this.output;
    this.#change(
      { masks: [...masks, rectPoints(centered(size, 0.25))] },
      { kind: "mask", index: masks.length, point: 0 }
    );
  }

  /** 選んでいる面かマスクを消す。最後の 1 面は消せない。 */
  removeItem(): void {
    const { kind, index } = this.#selection;
    const { faces, masks } = this.output;
    this.#change(
      kind === "face"
        ? { faces: without(faces, index) }
        : { masks: without(masks, index) },
      FIRST_FACE
    );
  }

  /** 選んでいる面の四隅を、出力の全体に戻す。 */
  resetQuad(): void {
    if (this.face === null) return;
    const { quad } = defaultCastOutput(this.output.size, this.#mapping.canvas)
      .faces[0]!;
    this.#replaceFace({ ...this.face, quad });
  }

  /** 選んでいる面の切り出し範囲を変える。仮想キャンバスからはみ出す分は縮める。 */
  setSource(change: Partial<Rect>): void {
    const { face } = this;
    if (face === null) return;
    const { canvas } = this.#mapping;
    const wanted = { ...face.source, ...change };
    const x = clamp(wanted.x, 0, canvas.width - 1);
    const y = clamp(wanted.y, 0, canvas.height - 1);
    this.#replaceFace({
      ...face,
      source: {
        x,
        y,
        width: clamp(wanted.width, 1, canvas.width - x),
        height: clamp(wanted.height, 1, canvas.height - y),
      },
    });
  }

  /**
   * 選んでいる点を動かす。出力の外へは出力 1 つぶんまで。面の隅は、凸が崩れる手前で止まって
   * 境界に沿って滑る。
   */
  movePoint(to: Point): void {
    const { point } = this.#selection;
    const { width, height } = this.output.size;
    const within = (at: number, edge: number): number =>
      clamp(
        at,
        -edge * CAST_OUTPUT_OVERSHOOT,
        edge * (1 + CAST_OUTPUT_OVERSHOOT)
      );
    const target = { x: within(to.x, width), y: within(to.y, height) };
    const { face, mask } = this;
    if (face !== null) {
      const corner = QUAD_CORNERS[point]!;
      this.#replaceFace({
        ...face,
        quad: {
          ...face.quad,
          [corner]: constrainQuadCorner(face.quad, corner, target),
        },
      });
    } else if (mask !== null) {
      this.#replaceMask(replaced(mask, point, target), point);
    }
  }

  nudge(by: Point): void {
    const { x, y } = this.points[this.#selection.point]!;
    this.movePoint({ x: x + by.x, y: y + by.y });
  }

  /** 選んでいる頂点と次の頂点の間に、頂点を足す。 */
  addPoint(): void {
    const { mask } = this;
    if (mask === null) return;
    const { point } = this.#selection;
    const a = mask[point]!;
    const b = mask[(point + 1) % mask.length]!;
    const middle = {
      x: Math.round((a.x + b.x) / 2),
      y: Math.round((a.y + b.y) / 2),
    };
    this.#replaceMask(
      [...mask.slice(0, point + 1), middle, ...mask.slice(point + 1)],
      point + 1
    );
  }

  removePoint(): void {
    const { mask } = this;
    if (mask === null || mask.length <= MIN_CAST_MASK_POINTS) return;
    const { point } = this.#selection;
    this.#replaceMask(without(mask, point), Math.max(point - 1, 0));
  }

  #replaceFace(face: CastFace): void {
    const { index } = this.#selection;
    this.#change({ faces: replaced(this.output.faces, index, face) });
  }

  #replaceMask(mask: CastMask, point: number): void {
    const { index } = this.#selection;
    this.#change(
      { masks: replaced(this.output.masks, index, mask) },
      { kind: "mask", index, point }
    );
  }

  /** 選んでいる出力を変える。 */
  #change(
    change: Partial<CastOutput>,
    selection?: Omit<MappingSelection, "output">
  ): void {
    const { output } = this.#selection;
    this.#commit(
      {
        outputs: replaced(this.#mapping.outputs, output, {
          ...this.output,
          ...change,
        }),
      },
      selection && { output, ...selection }
    );
  }

  #commit(change: Partial<CastMapping>, selection = this.#selection): void {
    const next = parseCastMapping({ ...this.#mapping, ...change });
    if (next === null) return;
    this.#mapping = next;
    this.#select(selection);
  }

  #select(selection: MappingSelection): void {
    this.#selection = selection;
    this.#onChange();
  }
}
