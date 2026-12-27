/**
 * 作品・面・会場のパネルの並べ方 (#1402)。大きさと最小化は、この端末に覚える。
 *
 * パネルの中身は組み替えない。受け側の iframe を付け替えると、絵が最初から読み直しになる。
 */

import { castSurfaceMessages } from "../../lib/i18n/cast-surfaces";
import { pageLocale } from "../ui/page-locale";
import {
  besideGap,
  evenPanes,
  readPanes,
  shareAt,
  togglePane,
  withShare,
  type PaneLayout,
} from "./pane-sizes";

const t = castSurfaceMessages(pageLocale());
const STORAGE_KEY = "p5stage:cast-panes";
/** これより狭ければ、縦に積む (CSS の画素)。 */
const STACK_BELOW = 600;
/** 矢印キー 1 回で動かす割合。 */
const STEP = 0.05;

export class Panes {
  readonly #root: HTMLElement;
  readonly #panes: HTMLElement[];
  readonly #gaps: HTMLElement[];
  readonly #onChange: () => void;
  #layout: PaneLayout;

  /** @param onChange 最小化が変わった。大きさだけの変化は、中身が自分で見る。 */
  constructor(root: HTMLElement, onChange: () => void) {
    this.#root = root;
    this.#onChange = onChange;
    this.#panes = [...root.querySelectorAll<HTMLElement>("[data-pane]")];
    this.#gaps = [...root.querySelectorAll<HTMLElement>("[data-gap]")];
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch {
      // 読めなければ均等に並べる。
    }
    this.#layout = readPanes(saved, this.#panes.length);
    this.#panes.forEach((pane, index) =>
      this.#head(pane).addEventListener("click", () => this.#toggle(index))
    );
    this.#gaps.forEach((gap, index) => this.#connect(gap, index));
    new ResizeObserver(() => this.#stack()).observe(root);
    this.#render();
  }

  isOpen(name: string): boolean {
    return !this.#layout.closed[this.#index(name)];
  }

  open(name: string): void {
    if (!this.isOpen(name)) this.#toggle(this.#index(name));
  }

  #index(name: string): number {
    return this.#panes.findIndex((pane) => pane.dataset.pane === name);
  }

  #head(pane: HTMLElement): HTMLElement {
    return pane.querySelector<HTMLElement>(".pane-head")!;
  }

  #toggle(index: number): void {
    this.#layout = togglePane(this.#layout, index);
    this.#render();
    this.#save();
    this.#onChange();
  }

  #save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#layout));
    } catch {
      // 覚えられなくても、今の並べ方は変わる。
    }
  }

  get #stacked(): boolean {
    return "stacked" in this.#root.dataset;
  }

  #stack(): void {
    const { clientWidth } = this.#root;
    if (clientWidth === 0) return;
    this.#root.toggleAttribute("data-stacked", clientWidth < STACK_BELOW);
    for (const gap of this.#gaps)
      gap.setAttribute(
        "aria-orientation",
        this.#stacked ? "horizontal" : "vertical"
      );
  }

  #render(): void {
    const { sizes, closed } = this.#layout;
    const alone = closed.filter((n) => !n).length === 1;
    this.#panes.forEach((pane, index) => {
      const open = !closed[index];
      pane.style.setProperty("--size", String(sizes[index]));
      pane.toggleAttribute("data-closed", !open);
      const head = this.#head(pane);
      head.setAttribute("aria-expanded", String(open));
      head.setAttribute("aria-disabled", String(open && alone));
      head.title = open ? t.minimize : t.restore;
    });
    this.#gaps.forEach((gap, index) => {
      const idle = besideGap(this.#layout, index) === null;
      gap.toggleAttribute("data-idle", idle);
      gap.tabIndex = idle ? -1 : 0;
      gap.setAttribute(
        "aria-valuenow",
        String(Math.round(shareAt(this.#layout, index) * 100))
      );
    });
  }

  #share(gap: number, share: number): void {
    this.#layout = withShare(this.#layout, gap, share);
    this.#render();
  }

  #connect(gap: HTMLElement, index: number): void {
    gap.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      gap.focus();
      gap.setPointerCapture(event.pointerId);
    });
    gap.addEventListener("pointermove", (event) => {
      if (!gap.hasPointerCapture(event.pointerId)) return;
      const pair = besideGap(this.#layout, index);
      if (pair === null) return;
      const [a, b] = pair.map((i) =>
        this.#panes[i]!.getBoundingClientRect()
      ) as [DOMRect, DOMRect];
      this.#share(
        index,
        this.#stacked
          ? (event.clientY - a.top) / (a.height + b.height)
          : (event.clientX - a.left) / (a.width + b.width)
      );
    });
    for (const end of ["pointerup", "pointercancel"])
      gap.addEventListener(end, () => this.#save());
    gap.addEventListener("dblclick", () => {
      const { closed } = this.#layout;
      this.#layout = { ...evenPanes(closed.length), closed };
      this.#render();
      this.#save();
    });
    gap.addEventListener("keydown", (event) => {
      const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[
        event.key
      ];
      if (by === undefined) return;
      // 作品や配置を動かすキーにしない。
      event.preventDefault();
      event.stopPropagation();
      this.#share(index, shareAt(this.#layout, index) + by * STEP);
      this.#save();
    });
  }
}
