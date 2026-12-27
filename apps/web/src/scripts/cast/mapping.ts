/**
 * マッピングの編集 (#1225)。何を選んでいて、どう変わるかだけを受け持ち、DOM には触れない。
 *
 * 変えた結果は必ず `parseCastMapping` を通し、読めない形 (潰れた四隅・範囲の外・上限を越えた数) に
 * なる変更は無かったことにする。なので、持っている設定はいつでも映せる。
 */

import {
  CAST_MAPPING_VERSION,
  PLAIN_CAST_COLOR,
  CAST_OUTPUT_OVERSHOOT,
  CAST_PLACED_VERSION,
  MAX_CAST_OFF,
  MAX_CAST_PLACEMENTS,
  MIN_CAST_MASK_POINTS,
  QUAD_CORNERS,
  constrainQuadCorner,
  defaultCastMapping,
  defaultCastOutput,
  parseCastMapping,
  rectQuad,
  type CastBeam,
  type CastBlend,
  type CastColor,
  type CastFace,
  type CastFitMode,
  type CastMapping,
  type CastMask,
  type CastMaskMarks,
  type CastOutput,
  type CastPlacement,
  type CastTest,
  type Edges,
  type OutputLayout,
  type Point,
  type Quad,
  type Rect,
  type OutputView,
  type Size,
} from "@p5stage/shared";

import {
  outputView,
  placedWhole,
  throwOf,
  type Venue,
} from "../../lib/stages/venue-view";

/** 選んだ面だけか、それのある立体の投影面すべてか。 */
export const SOLOS = ["surface", "solid"] as const;
export type Solo = (typeof SOLOS)[number];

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

/** ふちをぼかさない。 */
export const SHARP: Edges = { top: 0, right: 0, bottom: 0, left: 0 };

const FIRST_FACE = { kind: "face", index: 0, point: 0 } as const;

/** 元に戻せる回数。 */
const MAX_UNDO = 100;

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

/** 出力に渡す形。隠したマスクは、受け側に送らない。残りのマスクは、ぼかす幅だけを添える。 */
function withoutHiddenMasks(output: CastOutput): CastOutput {
  const { maskMarks, ...rest } = output;
  if (maskMarks === undefined) return output;
  const shown = maskMarks.filter(({ hidden }) => !hidden);
  return {
    ...rest,
    masks: rest.masks.filter((_, i) => !maskMarks[i]?.hidden),
    ...(shown.some(({ blur }) => blur) && {
      maskMarks: shown.map(({ blur }) => (blur ? { blur } : {})),
    }),
  };
}

export class MappingEditor {
  readonly #onChange: () => void;
  #mapping: CastMapping;
  /** 映している作品だけの、大きさの合わせ方 (#1439)。保存する設定には入れない。 */
  #ownFit: CastFitMode | null = null;
  /** 確認のために映しているもの (#1453)。保存する設定には入れない。 */
  #test: CastTest = {};
  /** 選んだ面か立体だけを映しているか (#1457)。保存する設定には入れない。 */
  #solo: Solo | null = null;
  #venue: Venue | null = null;
  #selection: MappingSelection = { output: 0, ...FIRST_FACE };
  /** 選んでいる投影面と、その上の配置。配置は、置いていない面を選んだときと、選んでいないときは無い。 */
  #surface: string | null = null;
  #placed: number | null = null;
  #past: CastMapping[] = [];
  #future: CastMapping[] = [];
  /** 1 つのドラッグの間の変更を、1 回で戻せるようにまとめているか。 */
  #gesture: "none" | "started" | "changed" = "none";

  constructor(canvas: Size, sizes: readonly Size[], onChange: () => void) {
    this.#mapping = defaultCastMapping(canvas, sizes);
    this.#onChange = onChange;
  }

  get mapping(): CastMapping {
    return this.#mapping;
  }

  /** いま効いている、大きさの合わせ方。 */
  get fit(): CastFitMode {
    return this.#ownFit ?? this.#mapping.fit;
  }

  /** 映している作品だけの合わせ方。null は設定に従う。 */
  get ownFit(): CastFitMode | null {
    return this.#ownFit;
  }

  get test(): CastTest {
    return this.#test;
  }

  setTest(test: CastTest): void {
    this.#test = test;
    this.#onChange();
  }

  /** 選んだものだけを映す範囲。面を選んでいないときと、面に配る形でないときは null。 */
  get solo(): Solo | null {
    return this.onSurfaces && this.#surface !== null ? this.#solo : null;
  }

  /** 面を選んでいなくても覚えておき、選んだときから効く。 */
  get soloWish(): Solo | null {
    return this.#solo;
  }

  setSolo(solo: Solo | null): void {
    this.#solo = solo;
    this.#onChange();
  }

  /** 出力に映す設定。選んだものだけを映す間は、ほかの面の配置を抜く。 */
  get #shown(): CastMapping {
    const { solo } = this;
    if (solo === null) return this.#mapping;
    const solidOf = (code: string) =>
      this.#venue?.surfaces.get(code)?.solid.code;
    const chosen = this.#surface!;
    const solid = solo === "solid" ? solidOf(chosen) : undefined;
    return {
      ...this.#mapping,
      placements: this.#mapping.placements!.filter(
        ({ surface }) =>
          surface === chosen ||
          (solid !== undefined && solidOf(surface) === solid)
      ),
    };
  }

  overrideFit(fit: CastFitMode | null): void {
    if (fit === this.#ownFit) return;
    this.#ownFit = fit;
    this.#onChange();
  }

  get selection(): MappingSelection {
    return this.#selection;
  }

  /** 選んでいる出力。 */
  get output(): CastOutput {
    const output = this.#mapping.outputs[this.#selection.output]!;
    if (!this.onSurfaces) return output;
    // 計算した絵の全体を 1 枚の面とみなし、四隅を現場の補正として動かす。
    const { size, correction } = output;
    const quad = correction ?? rectQuad({ x: 0, y: 0, ...size });
    const source = { x: 0, y: 0, ...this.#mapping.canvas };
    return { ...output, faces: [{ source, quad }] };
  }

  /** 投影面ごとに配る形か。違えば、出力の上に四隅を手で置く形。 */
  get onSurfaces(): boolean {
    return this.#mapping.placements !== undefined;
  }

  /** 選んでいる投影面の識別子。模型に無い面のこともある。 */
  get surface(): string | null {
    return this.#surface;
  }

  /** 選んでいる配置の番号。 */
  get placed(): number | null {
    return this.#placed;
  }

  get placement(): CastPlacement | null {
    return this.#placed === null
      ? null
      : (this.#mapping.placements?.[this.#placed] ?? null);
  }

  get canUndo(): boolean {
    return this.#past.length > 0;
  }

  get canRedo(): boolean {
    return this.#future.length > 0;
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

  /** `index` 番目のマスクの、形のほかの設定。 */
  maskMarks(index: number): CastMaskMarks {
    return this.output.maskMarks?.[index] ?? {};
  }

  /** ロックしたマスクを選んでいるか。 */
  get maskLocked(): boolean {
    const { kind, index } = this.#selection;
    return kind === "mask" && this.maskMarks(index).locked === true;
  }

  markMask(index: number, mark: "hidden" | "locked", on: boolean): void {
    const next = { ...this.maskMarks(index), [mark]: on || undefined };
    this.#change({
      maskMarks: replaced(this.#allMaskMarks(), index, next as CastMaskMarks),
    });
  }

  /** 選んでいるマスクの、ふちのぼかす幅 (出力の画素)。 */
  setMaskBlur(blur: number): void {
    const { kind, index } = this.#selection;
    if (kind !== "mask" || this.maskLocked) return;
    const next = { ...this.maskMarks(index), blur };
    this.#change({ maskMarks: replaced(this.#allMaskMarks(), index, next) });
  }

  #allMaskMarks(): CastMaskMarks[] {
    return this.output.masks.map((_, index) => this.maskMarks(index));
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
    const { canvas, outputs } = this.#mapping;
    const layout = {
      canvas,
      fit: this.fit,
      output: withoutHiddenMasks(outputs[output]!),
      ...this.#test,
    };
    if (this.#mapping.placements === undefined) return layout;
    const view = this.#venue && outputView(this.#venue, this.#shown, output);
    return { ...layout, view: view ?? DARK };
  }

  /** 模擬投影で模型に当てる、出力ごとの最終の絵。中身は出力窓に渡すものと同じ (#1404)。 */
  beams(): CastBeam[] {
    const venue = this.#venue;
    if (venue === null) return [];
    return this.#mapping.outputs.flatMap(({ size }, index) => {
      const thrown = throwOf(venue, index, size);
      return thrown ? [{ layout: this.layout(index), throw: thrown }] : [];
    });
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
    this.#surface = null;
    this.#placed = null;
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
          : {
              ...defaultCastOutput({ width, height }, mapping.canvas),
              off: current?.off,
              color: current?.color,
            }),
        code,
      };
    });
    // 開いたものに無い値を、前の設定から持ち込まない。
    this.#commit(
      { placements: undefined, blend: undefined, ...mapping, outputs },
      { output: 0, ...FIRST_FACE }
    );
    this.#past = [];
    this.#future = [];
    this.#onChange();
    return reset;
  }

  /** 投影面ごとに配る形と、出力の上に手で置く形を切り替える。手で置いた面は、配る間も残る。 */
  useSurfaces(on: boolean): void {
    if (on === this.onSurfaces) return;
    this.#surface = null;
    this.#placed = null;
    this.#commit(
      on
        ? { placements: [], blend: { width: 1 } }
        : { placements: undefined, blend: undefined },
      {
        output: this.#selection.output,
        ...FIRST_FACE,
      }
    );
  }

  /** 重なりの分け方。null なら、どの機器もそのまま映す。 */
  setBlend(blend: CastBlend | null): void {
    if (this.onSurfaces) this.#commit({ blend: blend ?? undefined });
  }

  /** 選んでいる出力の、明るさと色 (#1454)。 */
  get color(): CastColor {
    return this.output.color ?? PLAIN_CAST_COLOR;
  }

  setColor(change: Partial<CastColor>): void {
    this.#change({ color: { ...this.color, ...change } });
  }

  /** 選んでいる投影面に、`index` 番目の出力から映すかを切り替える。 */
  toggleOutput(index: number): void {
    const surface = this.#surface;
    const { outputs } = this.#mapping;
    const output = outputs[index];
    if (surface === null || output === undefined) return;
    const { off = [] } = output;
    const next = off.includes(surface)
      ? off.filter((code) => code !== surface)
      : [...off, surface];
    if (next.length > MAX_CAST_OFF) return;
    this.#commit({
      outputs: replaced(outputs, index, {
        ...output,
        off: next.length > 0 ? next : undefined,
      }),
    });
  }

  /** 投影面を選ぶ。作品を置いてあれば、いちばん手前の配置も選ぶ。 */
  selectSurface(surface: string | null): void {
    const at =
      this.#mapping.placements?.findLastIndex(
        (placement) => placement.surface === surface
      ) ?? -1;
    this.#surface = surface;
    this.#placed = at < 0 ? null : at;
    this.#onChange();
  }

  selectPlacement(index: number): void {
    const placement = this.#mapping.placements?.[index];
    if (placement === undefined) return;
    this.#surface = placement.surface;
    this.#placed = index;
    this.#onChange();
  }

  /** 選んでいる投影面に、作品の全体を置く。 */
  place(): void {
    const face = this.#surface && this.#venue?.surfaces.get(this.#surface);
    if (!face || this.#surface === null) return;
    const { canvas } = this.#mapping;
    this.#addPlacement(
      placedWhole(this.#surface, face, { x: 0, y: 0, ...canvas })
    );
  }

  duplicatePlacement(): void {
    const { placement } = this;
    if (placement !== null)
      this.#addPlacement({ ...placement, locked: undefined });
  }

  /** 配置を隠す・ロックする (#1427)。まとめて変えても、1 回で戻る。 */
  markPlacements(
    indices: readonly number[],
    mark: "hidden" | "locked",
    on: boolean
  ): void {
    const { placements } = this.#mapping;
    if (placements === undefined) return;
    this.#commit({
      placements: placements.map((placement, index) =>
        indices.includes(index)
          ? { ...placement, [mark]: on || undefined }
          : placement
      ),
    });
  }

  removePlacement(): void {
    const { placements } = this.#mapping;
    if (placements === undefined || this.#placed === null) return;
    if (this.placement?.locked) return;
    const index = this.#placed;
    this.#placed = null;
    this.#commit({ placements: without(placements, index) });
  }

  /** 選んでいる配置の、作品の範囲・面の上の四隅・ふちのぼかしを変える。 */
  changePlacement({
    source,
    area,
    fade,
  }: {
    readonly source?: Partial<Rect>;
    readonly area?: Quad;
    readonly fade?: Partial<Edges>;
  }): void {
    const { placements } = this.#mapping;
    const { placement } = this;
    if (placements === undefined || placement === null) return;
    if (placement.locked) return;
    this.#commit({
      placements: replaced(placements, this.#placed!, {
        ...placement,
        ...(source && { source: this.#within(placement.source, source) }),
        ...(area && { area }),
        ...(fade && { fade: { ...(placement.fade ?? SHARP), ...fade } }),
      }),
    });
  }

  #addPlacement(placement: CastPlacement): void {
    const { placements = [] } = this.#mapping;
    if (placements.length >= MAX_CAST_PLACEMENTS) return;
    this.#placed = placements.length;
    this.#commit({ placements: [...placements, placement] });
  }

  /** まとめて配る分のうち、ロックした配置のある面を除いたもの。 */
  spreadable(placements: readonly CastPlacement[]): CastPlacement[] {
    const locked = new Set(
      this.#mapping.placements?.flatMap((one) =>
        one.locked ? [one.surface] : []
      )
    );
    return placements.filter(({ surface }) => !locked.has(surface));
  }

  /**
   * 面ごとの配置をまとめて置く。同じ面にあったものと入れ替え、1 回で戻る。ロックした配置のある面は
   * 変えない。
   */
  spread(drafts: readonly CastPlacement[]): boolean {
    const placements = this.spreadable(drafts);
    const surfaces = new Set(placements.map(({ surface }) => surface));
    const kept = (this.#mapping.placements ?? []).filter(
      ({ surface }) => !surfaces.has(surface)
    );
    const all = [...kept, ...placements];
    if (placements.length === 0 || all.length > MAX_CAST_PLACEMENTS)
      return false;
    this.#surface = placements[0]!.surface;
    this.#placed = kept.length;
    this.#commit({ placements: all });
    return true;
  }

  undo(): void {
    this.#travel(this.#past, this.#future);
  }

  redo(): void {
    this.#travel(this.#future, this.#past);
  }

  #travel(from: CastMapping[], to: CastMapping[]): void {
    const mapping = from.pop();
    if (mapping === undefined) return;
    to.push(this.#mapping);
    this.#mapping = mapping;
    // 選んでいたものが無くなっていたら、選び直す。
    if (this.placement === null) this.#placed = null;
    const { output, kind, index } = this.#selection;
    const { faces, masks } = this.output;
    const kept = (kind === "face" ? faces : masks)[index] !== undefined;
    this.#select(
      kept
        ? {
            ...this.#selection,
            point: Math.min(this.#selection.point, this.points.length - 1),
          }
        : { output, ...FIRST_FACE }
    );
  }

  /** ドラッグの始めと終わり。間の変更は、まとめて 1 回で戻る。 */
  startGesture(): void {
    this.#gesture = "started";
  }

  endGesture(): void {
    this.#gesture = "none";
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
    if (this.onSurfaces) return;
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
      {
        masks: [...masks, rectPoints(centered(size, 0.25))],
        maskMarks: [...this.#allMaskMarks(), {}],
      },
      { kind: "mask", index: masks.length, point: 0 }
    );
  }

  /** 選んでいる面かマスクを消す。最後の 1 面は消せない。 */
  removeItem(): void {
    const { kind, index } = this.#selection;
    const { faces, masks } = this.output;
    if ((kind === "face" && this.onSurfaces) || this.maskLocked) return;
    this.#change(
      kind === "face"
        ? { faces: without(faces, index) }
        : {
            masks: without(masks, index),
            maskMarks: without(this.#allMaskMarks(), index),
          },
      FIRST_FACE
    );
  }

  /** 選んでいる面の四隅を、出力の全体に戻す。 */
  resetQuad(): void {
    if (this.face === null) return;
    const { size } = this.output;
    const { quad } = this.onSurfaces
      ? { quad: rectQuad({ x: 0, y: 0, ...size }) }
      : defaultCastOutput(size, this.#mapping.canvas).faces[0]!;
    this.#replaceFace({ ...this.face, quad });
  }

  /** 選んでいる面の切り出し範囲を変える。仮想キャンバスからはみ出す分は縮める。 */
  setSource(change: Partial<Rect>): void {
    const { face } = this;
    if (face === null) return;
    this.#replaceFace({ ...face, source: this.#within(face.source, change) });
  }

  /** 選んでいる面の、ふちのぼかす幅を変える (出力の画素)。 */
  setFade(change: Partial<Edges>): void {
    const { face } = this;
    if (face === null || this.onSurfaces) return;
    this.#replaceFace({
      ...face,
      fade: { ...(face.fade ?? SHARP), ...change },
    });
  }

  #within(source: Rect, change: Partial<Rect>): Rect {
    const { canvas } = this.#mapping;
    const wanted = { ...source, ...change };
    const x = clamp(wanted.x, 0, canvas.width - 1);
    const y = clamp(wanted.y, 0, canvas.height - 1);
    return {
      x,
      y,
      width: clamp(wanted.width, 1, canvas.width - x),
      height: clamp(wanted.height, 1, canvas.height - y),
    };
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
    } else if (mask !== null && !this.maskLocked) {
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
    if (mask === null || this.maskLocked) return;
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
    if (mask === null || this.maskLocked) return;
    if (mask.length <= MIN_CAST_MASK_POINTS) return;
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
    const { faces, ...rest } = change;
    const { size } = this.output;
    const quad = faces?.[0]?.quad;
    // 元の四隅に戻したら、補正を持たない形に戻す。
    const whole = JSON.stringify(rectQuad({ x: 0, y: 0, ...size }));
    const correction = JSON.stringify(quad) === whole ? undefined : quad;
    this.#commit(
      {
        outputs: replaced(this.#mapping.outputs, output, {
          ...this.#mapping.outputs[output]!,
          ...(this.onSurfaces
            ? { ...rest, ...(faces && { correction }) }
            : change),
        }),
      },
      selection && { output, ...selection }
    );
  }

  #commit(change: Partial<CastMapping>, selection = this.#selection): void {
    const changed = { ...this.#mapping, ...change };
    const next = parseCastMapping({
      ...changed,
      version:
        changed.placements === undefined
          ? CAST_MAPPING_VERSION
          : CAST_PLACED_VERSION,
    });
    if (next === null) return;
    if (this.#gesture !== "changed")
      this.#past = [...this.#past.slice(1 - MAX_UNDO), this.#mapping];
    if (this.#gesture === "started") this.#gesture = "changed";
    this.#future = [];
    this.#mapping = next;
    this.#select(selection);
  }

  #select(selection: MappingSelection): void {
    this.#selection = selection;
    this.#onChange();
  }
}
