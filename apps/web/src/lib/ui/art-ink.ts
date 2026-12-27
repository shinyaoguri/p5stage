/**
 * 作品に重ねた文字を、明るい色と暗い色のどちらで書くか (#1276 / ADR 1276)。DOM に触らない。
 *
 * ランナーが答える明るさのマスごとに決め、文字は自分の真ん中のマスに従う。まわりに読めなくなる
 * 明るさがあるマスでは、文字にぼかさない細い縁を付ける。
 */

import {
  LUMA_CELLS,
  LUMA_COLUMNS,
  LUMA_ROWS,
  decodeLuma,
} from "@p5stage/shared";

/** 文字の色の側。`light` は暗い作品に載せる明るい文字。 */
export type Ink = "light" | "dark";

/**
 * 判断に使う文字の明るさ。構文の色はまちまちなので、`inkColor` が寄せる先の、読みにくい側の値に
 */
const LIGHT_INK = 0.45;
const DARK_INK = 0.07;

/** WCAG の比で足す、まわりの光の分。 */
const FLARE = 0.05;
/** 明るい文字と暗い文字の読みやすさが釣り合う、作品の明るさ (`FLARE` を足した値)。 */
const BALANCE = Math.sqrt((LIGHT_INK + FLARE) * (DARK_INK + FLARE));

/** 釣り合いからこれだけ離れたら、続けて 2 回で替える (2 を底とする対数)。 */
const FLIP = 0.25;
/** ここまで離れたら読めないので、待たずに替える。 */
const FLIP_NOW = 0.58;

/** まわりとの比がこれを下回ったら縁を付け、上回ったら外す。間は前のまま。 */
const EDGE_ON = 3;
const EDGE_OFF = 3.6;

const LUMINANCE = Float32Array.from({ length: 256 }, (_, i) => decodeLuma(i));

/** 縦か横に 3 マスを見て、最小・最大・和を取る。端は内側のマスを繰り返す。 */
function gather(
  from: Float32Array,
  to: Float32Array,
  stepX: 0 | 1,
  pick: (a: number, b: number, c: number) => number
): void {
  for (let y = 0; y < LUMA_ROWS; y++) {
    for (let x = 0; x < LUMA_COLUMNS; x++) {
      const at = y * LUMA_COLUMNS + x;
      const before = stepX
        ? at - (x > 0 ? 1 : 0)
        : at - (y > 0 ? LUMA_COLUMNS : 0);
      const after = stepX
        ? at + (x < LUMA_COLUMNS - 1 ? 1 : 0)
        : at + (y < LUMA_ROWS - 1 ? LUMA_COLUMNS : 0);
      to[at] = pick(from[before]!, from[at]!, from[after]!);
    }
  }
}

const mean = (a: number, b: number, c: number) => (a + b + c) / 3;

export class InkField {
  readonly #dark = new Uint8Array(LUMA_CELLS);
  readonly #edge = new Uint8Array(LUMA_CELLS);
  /** 替えたい側に続けて傾いた回数。 */
  readonly #leaning = new Uint8Array(LUMA_CELLS);
  readonly #source = new Float32Array(LUMA_CELLS);
  readonly #half = new Float32Array(LUMA_CELLS);
  readonly #mean = new Float32Array(LUMA_CELLS);
  readonly #min = new Float32Array(LUMA_CELLS);
  readonly #max = new Float32Array(LUMA_CELLS);
  #known = false;

  /** 測った明るさを入れる。どこかのマスの答えが変わったら true。 */
  update(luma: Uint8Array): boolean {
    for (let i = 0; i < LUMA_CELLS; i++)
      this.#source[i] = LUMINANCE[luma[i] ?? 0]!;
    for (const [to, pick] of [
      [this.#mean, mean],
      [this.#min, Math.min],
      [this.#max, Math.max],
    ] as const) {
      gather(this.#source, this.#half, 1, pick);
      gather(this.#half, to, 0, pick);
    }

    let changed = !this.#known;
    for (let i = 0; i < LUMA_CELLS; i++) {
      const lean = Math.log2((this.#mean[i]! + FLARE) / BALANCE);
      const wasDark = this.#dark[i]!;
      let dark = wasDark;
      if (!this.#known) dark = lean > 0 ? 1 : 0;
      else {
        const against = wasDark ? -lean : lean;
        if (against > FLIP_NOW) dark = 1 - wasDark;
        else if (against > FLIP) {
          this.#leaning[i]!++;
          if (this.#leaning[i]! >= 2) dark = 1 - wasDark;
        } else this.#leaning[i] = 0;
      }
      if (dark !== wasDark) {
        this.#dark[i] = dark;
        this.#leaning[i] = 0;
        changed = true;
      }

      const worst = dark
        ? (this.#min[i]! + FLARE) / (DARK_INK + FLARE)
        : (LIGHT_INK + FLARE) / (this.#max[i]! + FLARE);
      const wasEdge = this.#edge[i]!;
      const edge = worst < EDGE_ON ? 1 : worst > EDGE_OFF ? 0 : wasEdge;
      if (edge !== wasEdge) {
        this.#edge[i] = edge;
        changed = true;
      }
    }
    this.#known = true;
    return changed;
  }

  /** 明るさが分からない。元の色のまま、どこでも縁を付けて読めるようにする。 */
  assume(ink: Ink): void {
    this.#dark.fill(ink === "dark" ? 1 : 0);
    this.#edge.fill(1);
    this.#leaning.fill(0);
    this.#known = false;
  }

  /** 実行面の中の位置 (0〜1) のマス。外は端のマスにする。 */
  cellAt(x: number, y: number): number {
    const column = clamp(Math.floor(x * LUMA_COLUMNS), LUMA_COLUMNS - 1);
    const row = clamp(Math.floor(y * LUMA_ROWS), LUMA_ROWS - 1);
    return row * LUMA_COLUMNS + column;
  }

  /** そのマスの答えを 1 つの数にしたもの。0・1 は明るい文字、2・3 は暗い文字で、奇数は縁付き。 */
  styleAt(cell: number): number {
    return this.#dark[cell]! * 2 + this.#edge[cell]!;
  }
}

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));

export const inkOf = (style: number): Ink => (style >= 2 ? "dark" : "light");
export const hasEdge = (style: number): boolean => style % 2 === 1;

/** 全角の字は半角 2 つ分の幅で並ぶ (等幅の書体)。 */
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\ud83c-\ud83e\ud840-\ud87f][\udc00-\udfff]/;

export interface InkRun {
  readonly start: number;
  readonly end: number;
  readonly style: number;
}

/**
 * 1 行の文字を、同じ書き方が続く範囲に分ける。空白は見えないので、前の範囲に含める。
 *
 * @param styleAt 行の左端からの位置 (行の幅に対する 0〜1) → 書き方
 */
export function inkRuns(
  text: string,
  styleAt: (share: number) => number
): InkRun[] {
  const glyphs = [...text];
  const widths = glyphs.map((glyph) => (WIDE.test(glyph) ? 2 : 1));
  const total = widths.reduce((sum, width) => sum + width, 0);
  const runs: InkRun[] = [];
  let start = 0;
  let style: number | null = null;
  let offset = 0;
  let along = 0;
  for (const [index, glyph] of glyphs.entries()) {
    if (glyph.trim() !== "") {
      const next = styleAt((along + widths[index]! / 2) / total);
      if (style !== null && next !== style) {
        runs.push({ start, end: offset, style });
        start = offset;
      }
      style = next;
    }
    along += widths[index]!;
    offset += glyph.length;
  }
  if (style !== null) runs.push({ start, end: offset, style });
  return runs;
}
