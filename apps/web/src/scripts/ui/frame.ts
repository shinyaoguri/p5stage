/**
 * 枠の線と十字を 1 枚の SVG に描く部品 (ADR 0064 追記「枠と十字の描き方」)。
 *
 * 箱 (`host`) の先頭に `<svg class="frame">` を置き、箱の大きさに合わせて地・線・十字を
 * 同じ座標で描く。座標の計算は `lib/ui/frame-geometry.ts`。大きさが変われば
 * ResizeObserver で描き直す (中身の出し入れ・画面の幅の変化)。
 *
 * - 箱に CSS の `border` と `background` は付けない。枠と地はこの SVG が受け持つ
 * - 箱は `position` を持ち (SVG の基準)、SVG は `z-index: -1` で中身の後ろに回る
 *   (`isolation: isolate` で箱の中に閉じる — styles/frame.css)
 * - 線の太さと十字の長さはトークン (`--stroke` / `--cross`) を読む。色は CSS が
 *   `--fg` / `--bg` で塗る
 *
 * 出現の動き (`appear.ts`) は、ここで作った部品 (`FrameParts`) を動かす。
 */

import "../../styles/frame.css";

import {
  CORNERS,
  SIDES,
  type Corner,
  type Side,
} from "../../lib/ui/appear-schedule";
import { frameGeometry } from "../../lib/ui/frame-geometry";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface FrameParts {
  readonly ground: SVGRectElement;
  readonly lines: Readonly<Partial<Record<Side, SVGLineElement>>>;
  readonly crosses: Readonly<Partial<Record<Corner, SVGPathElement>>>;
}

export interface FrameOptions {
  /** 枠の線を引くか。作品の実行面のように枠の無い箱では十字を角そのものに置く。 */
  readonly bordered: boolean;
  /** メニューの外枠だけは四隅の十字を作らない (ADR 0154)。 */
  readonly crosses?: boolean;
}

export interface Frame {
  readonly svg: SVGSVGElement;
  readonly parts: FrameParts;
  /** 描き直しを止めて SVG を外す。 */
  remove(): void;
}

export function drawFrame(host: HTMLElement, options: FrameOptions): Frame {
  host.classList.add("frame-host");

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.classList.add("frame");
  // 飾りなので読み上げにもフォーカスにも渡さない。
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const ground = document.createElementNS(SVG_NS, "rect");
  ground.classList.add("frame-ground");
  svg.appendChild(ground);

  const lines: Partial<Record<Side, SVGLineElement>> = {};
  if (options.bordered) {
    for (const side of SIDES) {
      const line = document.createElementNS(SVG_NS, "line");
      line.classList.add("frame-line");
      line.dataset.side = side;
      // 長さを 1 と見なす。伸びる動きは `stroke-dashoffset` を 1 → 0 にするだけで済み、
      // 箱の大きさが変わっても動きの値を作り直さなくてよい。
      line.setAttribute("pathLength", "1");
      svg.appendChild(line);
      lines[side] = line;
    }
  }

  const crosses: Partial<Record<Corner, SVGPathElement>> = {};
  if (options.crosses !== false) {
    for (const corner of CORNERS) {
      const path = document.createElementNS(SVG_NS, "path");
      path.classList.add("frame-cross");
      path.dataset.corner = corner;
      svg.appendChild(path);
      crosses[corner] = path;
    }
  }

  // `prepend` は Workers の型 (HTMLRewriter の Element) と名前がぶつかるので使わない。
  host.insertBefore(svg, host.firstChild);

  const redraw = (width: number, height: number): void => {
    const style = getComputedStyle(host);
    const geometry = frameGeometry(width, height, {
      stroke: readPx(style, "--stroke", 1.5),
      cross: readPx(style, "--cross", 13),
      bordered: options.bordered,
    });
    setAttributes(ground, {
      x: geometry.ground.x,
      y: geometry.ground.y,
      width: Math.max(0, geometry.ground.width),
      height: Math.max(0, geometry.ground.height),
    });
    for (const side of SIDES) {
      const line = lines[side];
      const segment = geometry.lines[side];
      if (line === undefined || segment === undefined) continue;
      setAttributes(line, {
        x1: segment.from.x,
        y1: segment.from.y,
        x2: segment.to.x,
        y2: segment.to.y,
      });
    }
    for (const corner of CORNERS) {
      crosses[corner]?.setAttribute("d", geometry.crossPaths[corner]);
    }
  };

  // 端数の大きさ (例: 176.5px) をそのまま使うため、`offsetWidth` (整数に丸める) ではなく
  // ResizeObserver の border-box の値を取る。最初の通知は観察を始めた直後の描画の前に来る。
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const size = entry.borderBoxSize[0];
      if (size === undefined) continue;
      redraw(size.inlineSize, size.blockSize);
    }
  });
  observer.observe(host);

  return {
    svg,
    parts: { ground, lines, crosses },
    remove(): void {
      observer.disconnect();
      svg.remove();
      host.classList.remove("frame-host");
    },
  };
}

/** `--stroke: 1.5px` のような長さのトークンを px の数で読む。読めなければ既定値。 */
function readPx(
  style: CSSStyleDeclaration,
  name: string,
  fallback: number
): number {
  const value = Number.parseFloat(style.getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
}

function setAttributes(element: Element, values: Record<string, number>): void {
  for (const [name, value] of Object.entries(values)) {
    element.setAttribute(name, String(value));
  }
}
