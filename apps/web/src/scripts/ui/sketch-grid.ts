/**
 * 作品の一覧の交点の十字と、大きさの切り替え (#417 / ADR 0064 追記「一覧」)。
 *
 * - **十字**: ぎっしり並べた一覧 (`[data-grid-crosses]`) に 1 枚の SVG を重ね、作品と作品の
 *   間の交点ごとに十字を打つ。どこに打つかは並んだ位置から測る (`gridCrossPoints`)。幅が
 *   変わったとき・無限スクロールで作品が増えたとき・大きさを切り替えたときに測り直す
 * - **縁**: 作品の色の上でも読めるよう、十字の下に地の色の少し太く長い十字を 1 つの形で敷く
 * - **大きさ**: 4 段階の切り替え (`[data-grid-size]`)。選んだ値は `<html data-tile-size>` に
 *   書き (一覧の CSS が `--tile` を選ぶ)、端末ごとに `localStorage` に覚える。覚えた値は
 *   描画の前に SketchGrid.astro の小さな inline スクリプトが当てているので、ここは
 *   切り替えを組み立てるだけ。JS が無ければ切り替えは出さず、初期値 (小) で並ぶ
 */

import {
  crossesPath,
  gridCrossPoints,
  type TileRect,
} from "../../lib/sketches/grid-crosses";
import {
  SKETCH_GRID_SIZE_STORAGE_KEY,
  isSketchGridSize,
  resolveSketchGridSize,
  type SketchGridSize,
} from "../../lib/sketches/grid-size";

/** 十字を重ねる一覧の器 (中に一覧の `<ul>` がある)。 */
export const GRID_CROSSES_SELECTOR = "[data-grid-crosses]";
/** 大きさの切り替えの群。中のボタンが `data-grid-size-option` に値を持つ。 */
const GRID_SIZE_SELECTOR = "[data-grid-size]";

/** 縁の太さと全長 (ADR 0064 追記「一覧」)。十字 (`--stroke` / `--cross`) より一回り大きい。 */
const HALO_WIDTH = 3.5;
const HALO_LENGTH = 15;

const SVG_NS = "http://www.w3.org/2000/svg";

/** トークンの長さ (`13px` など) を読む。読めなければ `fallback`。 */
function lengthToken(element: Element, name: string, fallback: number): number {
  const value = Number.parseFloat(
    getComputedStyle(element).getPropertyValue(name)
  );
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

class GridCrosses {
  readonly #frame: HTMLElement;
  readonly #list: HTMLElement;
  readonly #halo: SVGPathElement;
  readonly #cross: SVGPathElement;
  #scheduled = false;

  constructor(frame: HTMLElement, list: HTMLElement) {
    this.#frame = frame;
    this.#list = list;

    // 飾り。読み上げもポインタも受けない (リンクはカードが持つ)。
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "grid-crosses");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    this.#halo = document.createElementNS(SVG_NS, "path");
    this.#halo.setAttribute("class", "grid-crosses-halo");
    this.#cross = document.createElementNS(SVG_NS, "path");
    this.#cross.setAttribute("class", "grid-crosses-mark");
    svg.appendChild(this.#halo);
    svg.appendChild(this.#cross);
    frame.appendChild(svg);

    new ResizeObserver(() => this.schedule()).observe(list);
    // 無限スクロールで続きの作品が足される (infinite-list.ts)。
    new MutationObserver(() => this.schedule()).observe(list, {
      childList: true,
    });
    this.schedule();
  }

  /** 次の描画の前に 1 回だけ測り直す (続けて呼ばれてもまとめる)。 */
  schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    requestAnimationFrame(() => {
      this.#scheduled = false;
      this.#draw();
    });
  }

  #draw(): void {
    const base = this.#list.getBoundingClientRect();
    const rects: TileRect[] = [];
    for (const item of this.#list.children) {
      const rect = item.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      rects.push({
        x: rect.left - base.left,
        y: rect.top - base.top,
        width: rect.width,
        height: rect.height,
      });
    }
    const points = gridCrossPoints(rects);
    const length = lengthToken(this.#frame, "--cross", 13);
    const width = lengthToken(this.#frame, "--stroke", 1.5);
    this.#halo.setAttribute("d", crossesPath(points, HALO_LENGTH, HALO_WIDTH));
    this.#cross.setAttribute("d", crossesPath(points, length, width));
  }
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(SKETCH_GRID_SIZE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(size: SketchGridSize): void {
  try {
    window.localStorage.setItem(SKETCH_GRID_SIZE_STORAGE_KEY, size);
  } catch {
    // 覚えられないだけで、今の並びは変わる。
  }
}

/** ページの一覧すべてに十字を重ね、大きさの切り替えを組み立てる。 */
export function startSketchGrid(): void {
  const crosses: GridCrosses[] = [];
  for (const frame of document.querySelectorAll<HTMLElement>(
    GRID_CROSSES_SELECTOR
  )) {
    const list = frame.querySelector<HTMLElement>(":scope > ul");
    if (list !== null) crosses.push(new GridCrosses(frame, list));
  }

  const groups = [
    ...document.querySelectorAll<HTMLElement>(GRID_SIZE_SELECTOR),
  ];
  if (groups.length === 0) return;

  const root = document.documentElement;
  const apply = (size: SketchGridSize) => {
    root.dataset.tileSize = size;
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      "[data-grid-size-option]"
    )) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.gridSizeOption === size)
      );
    }
    for (const grid of crosses) grid.schedule();
  };

  let current = resolveSketchGridSize(readStored());
  apply(current);

  for (const group of groups) {
    group.hidden = false;
    group.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "[data-grid-size-option]"
      );
      const size = button?.dataset.gridSizeOption;
      // 今の大きさを押しても何も起きない (押すたびに反転しない)。
      if (!isSketchGridSize(size) || size === current) return;
      current = size;
      apply(size);
      writeStored(size);
    });
  }
}
