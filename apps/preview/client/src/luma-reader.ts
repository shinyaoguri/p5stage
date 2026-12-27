/**
 * 表示中の作品の明るさを、粗いマスで測る (#1276 / ADR 1276)。
 *
 * 本体が、作品に重ねた文字の色を決めるのに使う。画像は作らず、残さない。
 */

import {
  LUMA_CELLS,
  LUMA_COLUMNS,
  LUMA_ROWS,
  encodeLuma,
} from "@p5stage/shared";

/** 0〜255 の sRGB の値 → 線形の明るさ。 */
const LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** 塗りの無い地の `background-color` の計算値。 */
const TRANSPARENT = "rgba(0, 0, 0, 0)";

function backgroundOf(element: Element | null): string | null {
  const view = element?.ownerDocument.defaultView;
  if (!element || !view) return null;
  const color = view.getComputedStyle(element).backgroundColor;
  return color === TRANSPARENT || color === "" ? null : color;
}

/**
 * 読むのに掛かった時間の何倍、次まで空けるか。大きな canvas や遅い端末でも、作品の描画から
 * 取る時間を 5% ほどに抑える。
 */
const REST = 20;

export class LumaReader {
  #waiting = false;
  #nextAt = 0;

  /**
   * 作品が次に描いた直後の明るさを答える。WebGL の canvas は、描いたのと同じ番でしか
   * 読めないことがある。
   */
  request(
    activeDocument: () => Document | null,
    answer: (luma: Uint8Array | null) => void
  ): void {
    if (this.#waiting) return;
    this.#waiting = true;
    const measure = () => {
      this.#waiting = false;
      const start = performance.now();
      const luma = this.#read(activeDocument());
      const end = performance.now();
      this.#nextAt = end + (end - start) * REST;
      answer(luma);
    };
    setTimeout(
      () => {
        // 作品の文書は待つ間に差し替わりうる。差し替わると、頼んだ描画は来ない。
        const view = activeDocument()?.defaultView ?? window;
        const fallback = setTimeout(() => {
          view.cancelAnimationFrame(frame);
          measure();
        }, 500);
        const frame = view.requestAnimationFrame(() => {
          clearTimeout(fallback);
          measure();
        });
      },
      Math.max(0, this.#nextAt - performance.now())
    );
  }

  #context: CanvasRenderingContext2D | null = null;

  /**
   * 今の明るさ。読めなければ null (CORS 無しの画像で汚れた canvas など)。
   * 動いている作品が無ければ、見えているランナーの地の明るさを答える。
   */
  #read(doc: Document | null): Uint8Array | null {
    const context = (this.#context ??= createContext());
    const view = doc?.defaultView;
    if (context === null) return null;

    context.fillStyle =
      backgroundOf(doc?.body ?? null) ??
      backgroundOf(doc?.documentElement ?? null) ??
      backgroundOf(document.body) ??
      "#000";
    context.fillRect(0, 0, LUMA_COLUMNS, LUMA_ROWS);

    try {
      if (doc && view && view.innerWidth > 0 && view.innerHeight > 0) {
        const scaleX = LUMA_COLUMNS / view.innerWidth;
        const scaleY = LUMA_ROWS / view.innerHeight;
        for (const canvas of doc.querySelectorAll("canvas")) {
          const rect = canvas.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (canvas.width === 0 || canvas.height === 0) continue;
          context.drawImage(
            canvas,
            rect.left * scaleX,
            rect.top * scaleY,
            rect.width * scaleX,
            rect.height * scaleY
          );
        }
      }
      const { data } = context.getImageData(0, 0, LUMA_COLUMNS, LUMA_ROWS);
      const luma = new Uint8Array(LUMA_CELLS);
      for (let i = 0; i < LUMA_CELLS; i++) {
        const at = i * 4;
        luma[i] = encodeLuma(
          0.2126 * LINEAR[data[at] as number]! +
            0.7152 * LINEAR[data[at + 1] as number]! +
            0.0722 * LINEAR[data[at + 2] as number]!
        );
      }
      return luma;
    } catch {
      // 一度汚れた canvas は読めないままになる。次は作り直す。
      this.#context = null;
      return null;
    }
  }
}

function createContext(): CanvasRenderingContext2D | null {
  const canvas = document.createElement("canvas");
  canvas.width = LUMA_COLUMNS;
  canvas.height = LUMA_ROWS;
  return canvas.getContext("2d", { alpha: false, willReadFrequently: true });
}
