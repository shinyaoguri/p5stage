/**
 * 作品一覧のホバーと大きさの切り替え。密度は端末に覚え、描画前に SketchGrid.astro が当てる。
 */
import { entryOffset } from "../../lib/sketches/card-entry";
import {
  SKETCH_GRID_SIZE_STORAGE_KEY,
  isSketchGridSize,
  resolveSketchGridSize,
  type SketchGridSize,
} from "../../lib/sketches/grid-size";

const GRID_SIZE_SELECTOR = "[data-grid-size]";
const CARD_SELECTOR = ".grid-dense:not(.grid-rail) a.card[href]";
const SVG_NS = "http://www.w3.org/2000/svg";

/** 作品の画像内にだけ描く。周長を 4 とし、進入点を中心に 1 本の破線の両端を伸ばす。 */
function drawHoverFrame(box: HTMLElement, offset: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.classList.add("card-hover-frame");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  // Chromium は calc() を含む stroke-dashoffset を途中で切り替えてしまう。
  // 両端を数値で渡すと、線が伸びる間も始点が連続して移動する。
  svg.style.setProperty("--dash-start", String(-offset));
  svg.style.setProperty("--dash-end", String(2 - offset));
  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("width", "100%");
  rect.setAttribute("height", "100%");
  rect.setAttribute("pathLength", "4");
  svg.appendChild(rect);
  box.appendChild(svg);
  return svg;
}

/** ページに 1 組だけ登録する。棚や追加読み込みのカードも同じイベントで扱う。 */
function startCardHover(): void {
  let last: { x: number; y: number; id: number } | undefined;
  let active: { area: HTMLElement; frame: SVGSVGElement } | undefined;
  function clear(): void {
    active?.frame.remove();
    active = undefined;
  }

  // pointerover は同じ位置の pointermove より先に届く。移動中は直前の点だけを覚える。
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    last = { x: event.clientX, y: event.clientY, id: event.pointerId };
  });
  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch" || !(event.target instanceof Element)) {
      return;
    }
    const card = event.target.closest<HTMLAnchorElement>(CARD_SELECTOR);
    if (!card) return;
    const box = card.querySelector<HTMLElement>(".thumb-box");
    if (!box) return;
    // 説明が画像の外にある見本では、題を経由して画像に入った点から描く。
    const area = box.hasAttribute("data-hover-area") ? box : card;
    if (!area.contains(event.target) || area === active?.area) return;
    clear();
    const bounds = box.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const offset = entryOffset(
      bounds,
      { x: event.clientX, y: event.clientY },
      last?.id === event.pointerId ? last : undefined
    );
    active = { area, frame: drawHoverFrame(box, offset) };
  });
  document.addEventListener("pointerout", (event) => {
    if (event.pointerType === "touch") return;
    if (event.relatedTarget === null) last = undefined;
    if (!active) return;
    if (
      event.relatedTarget instanceof Node &&
      active.area.contains(event.relatedTarget)
    ) {
      return;
    }
    clear();
  });
  function reset(): void {
    last = undefined;
    clear();
  }
  document.addEventListener("pointercancel", reset);
  window.addEventListener("blur", reset);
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

export function startSketchGrid(): void {
  startCardHover();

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
