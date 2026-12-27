/**
 * 投影を合わせるためのテストパターン (#1453)。作品の canvas の代わりに取り込むので、面の範囲・四隅の
 * 補正・マスク・模擬投影を、作品と同じ経路で通る。
 */

import type { CastPattern, Size } from "@p5stage/shared";

/** 方眼の、短い辺を割る数。 */
const GRID_ROWS = 9;
/** 明るい順の色の帯。 */
const BARS = ["#fff", "#ff0", "#0ff", "#0f0", "#f0f", "#f00", "#00f", "#000"];
/** 下の段の、灰色の段の数。 */
const STEPS = 16;
/** 動きの柄が 1 往復する時間 (ms)。 */
const SWEEP_MS = 4000;

type Ink = Pick<
  CanvasRenderingContext2D,
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "fillRect"
  | "beginPath"
  | "arc"
  | "stroke"
>;

/** `at` は時計の時刻 (ms)。どの出力も同じ時計で描くので、動く柄の位置がそろう。 */
export function drawPattern(
  g: Ink,
  pattern: CastPattern,
  { width, height }: Size,
  at: number
): void {
  g.fillStyle = pattern === "white" ? "#fff" : "#000";
  g.fillRect(0, 0, width, height);
  if (pattern === "white") return;

  const thick = Math.max(2, Math.round(Math.min(width, height) / 270));
  if (pattern === "bars") {
    const top = Math.round(height * 0.75);
    BARS.forEach((color, i) => {
      g.fillStyle = color;
      const x = Math.round((width * i) / BARS.length);
      g.fillRect(x, 0, Math.ceil(width / BARS.length), top);
    });
    for (let i = 0; i < STEPS; i += 1) {
      const level = Math.round((255 * i) / (STEPS - 1));
      g.fillStyle = `rgb(${level},${level},${level})`;
      const x = Math.round((width * i) / STEPS);
      g.fillRect(x, top, Math.ceil(width / STEPS), height - top);
    }
    return;
  }

  g.fillStyle = "#fff";
  if (pattern === "motion") {
    // 縦と横の帯が、同じ速さで端から端へ往復する。欠けた描画や、出力どうしの遅れが段になって見える。
    const phase = (at % SWEEP_MS) / SWEEP_MS;
    const along = 1 - Math.abs(phase * 2 - 1);
    const band = thick * 6;
    g.fillRect(along * (width - band), 0, band, height);
    g.fillRect(0, along * (height - band), width, band);
    return;
  }

  // 中央から数えるので、中央の線がいつも通る。
  const step = Math.min(width, height) / GRID_ROWS;
  const line = (x: number, y: number, w: number, h: number) =>
    g.fillRect(Math.round(x), Math.round(y), w, h);
  for (let n = 0; n * step <= Math.max(width, height) / 2; n += 1)
    for (const side of n === 0 ? [0] : [-1, 1]) {
      const weight = n === 0 ? thick * 2 : thick;
      line(width / 2 + side * n * step - weight / 2, 0, weight, height);
      line(0, height / 2 + side * n * step - weight / 2, width, weight);
    }
  // 端が切れていないことが分かる縁と、つぶれが分かる円。
  line(0, 0, width, thick);
  line(0, height - thick, width, thick);
  line(0, 0, thick, height);
  line(width - thick, 0, thick, height);
  g.strokeStyle = "#fff";
  g.lineWidth = thick;
  g.beginPath();
  g.arc(width / 2, height / 2, step * 3, 0, Math.PI * 2);
  g.stroke();
}

/** 描いた柄を持っておき、変わったときだけ描き直す。 */
export class PatternSource {
  readonly #canvas = document.createElement("canvas");
  #drawn = "";

  current(
    pattern: CastPattern,
    size: Size
  ): { canvas: HTMLCanvasElement; size: Size } {
    const key = `${pattern} ${size.width} ${size.height}`;
    if (key !== this.#drawn || pattern === "motion") {
      if (this.#canvas.width !== size.width) this.#canvas.width = size.width;
      if (this.#canvas.height !== size.height)
        this.#canvas.height = size.height;
      const g = this.#canvas.getContext("2d");
      if (g !== null) drawPattern(g, pattern, size, Date.now());
      this.#drawn = key;
    }
    return { canvas: this.#canvas, size };
  }
}
