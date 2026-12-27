/**
 * 作品に重ねた文字の色を、下に見えている作品の明るさに合わせる (#1276 / ADR 1276)。
 *
 * 作品の明るさはランナーが答える (`PreviewHost.requestLuma`)。1 行の中でも色が変わるので、
 * 文字は要素を分けず CSS Custom Highlight で塗る。ボタンやログの行のような小さな部品は、
 * 要素ごとに `data-ink` を付け、その中の色のトークンを差し替える。
 */

import type { Ground } from "../../lib/theme";
import {
  InkField,
  hasEdge,
  inkOf,
  inkRuns,
  type Ink,
} from "../../lib/ui/art-ink";
import {
  edgeShadow,
  groundFor,
  inkColor,
  parseComputedColor,
} from "../../lib/ui/art-ink-colors";
import { HEX_COLOR } from "../../lib/ui/color";
import { currentGround } from "./page-theme";

/** 作品に尋ねる間隔。文字の色が変わるのに気づくには十分で、作品の描画を邪魔しない。 */
const INTERVAL_MS = 150;
/** 答えがこれだけ来なければ、尋ね直す (実行環境の読み込み直しで失われる)。 */
const LOST_MS = 2000;

/** 文字の並び。1 つの行の中に収まる範囲。 */
export interface TextPiece {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

export interface InkTheme {
  /** 構文の配色の名前。変わったら、覚えた色を捨てる。 */
  readonly name: string;
  /** 元の配色の地と本文の色。 */
  readonly ground: Ground;
  /** 影のぼかし (px)。0 なら付けない。 */
  readonly blur: number;
}

export interface ArtInkOptions {
  /** 作品の実行面。 */
  readonly stage: HTMLElement;
  /** 作品の明るさを尋ねる。まだ尋ねられなければ false。答えは `answer` に渡す。 */
  readonly request: () => boolean;
  /** 中が変わったら塗り直す範囲。 */
  readonly roots: readonly HTMLElement[];
  /** 文字ごとに塗る並び。見えている分だけを返す。 */
  readonly pieces: () => Iterable<TextPiece>;
  /** 要素ごとに色を替えるもの。 */
  readonly parts?: () => Iterable<HTMLElement>;
}

/** 部品が使う文字の色のトークン。 */
const PART_TOKENS = ["fg", "muted", "accent", "danger"] as const;

const ROOT_ATTRIBUTE = "data-art-ink";

export class ArtInk {
  readonly #options: ArtInkOptions;
  readonly #field = new InkField();
  readonly #range = document.createRange();
  readonly #sheet = new CSSStyleSheet();
  readonly #highlights = new Map<string, Highlight>();
  /** 要素の class → 元の配色での色。 */
  readonly #colors = new Map<string, string>();
  readonly #inked = new Set<HTMLElement>();
  readonly #observer = new MutationObserver(() => this.#paint());
  readonly #supported = "highlights" in CSS;
  #theme: InkTheme | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #askedAt: number | null = null;
  #startedAt = 0;
  #known = false;

  constructor(options: ArtInkOptions) {
    this.#options = options;
    document.adoptedStyleSheets.push(this.#sheet);
    const repaint = () => this.#paint();
    for (const root of options.roots) {
      root.addEventListener("scroll", repaint, {
        capture: true,
        passive: true,
      });
    }
    window.addEventListener("resize", repaint);
  }

  /** 合わせる (`theme`) か、元の色のままにする (null)。 */
  set(theme: InkTheme | null): void {
    const was = this.#theme;
    this.#theme = theme;
    if (theme === null) {
      if (was !== null) this.#stop();
      return;
    }
    if (
      was?.name !== theme.name ||
      was.blur !== theme.blur ||
      was.ground.bg !== theme.ground.bg ||
      was.ground.fg !== theme.ground.fg
    ) {
      this.#resetColors();
      this.#addSides(theme);
    }
    if (was === null) this.#start();
    else this.#paint();
  }

  answer(luma: Uint8Array | null): void {
    this.#askedAt = null;
    if (this.#theme === null) return;
    if (luma === null) this.#giveUp();
    else if (this.#field.update(luma) || !this.#known) {
      this.#known = true;
      this.#paint();
    }
  }

  #start(): void {
    this.#startedAt = performance.now();
    document.documentElement.setAttribute(ROOT_ATTRIBUTE, "");
    for (const root of this.#options.roots) {
      this.#observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden"],
      });
    }
    this.#timer = setInterval(() => this.#ask(), INTERVAL_MS);
    this.#ask();
  }

  #stop(): void {
    clearInterval(this.#timer);
    this.#observer.disconnect();
    this.#askedAt = null;
    this.#known = false;
    this.#resetColors();
    document.documentElement.removeAttribute(ROOT_ATTRIBUTE);
    for (const element of this.#inked) clearInk(element);
    this.#inked.clear();
  }

  #ask(): void {
    if (document.hidden) return;
    const now = performance.now();
    if (this.#askedAt !== null && now - this.#askedAt < LOST_MS) return;
    // 答えない実行環境 (古い版・止まった作品) では、最後に分かった明るさのままにする。
    if (!this.#known && now - this.#startedAt > LOST_MS) this.#giveUp();
    this.#askedAt = this.#options.request() ? now : null;
  }

  /** 明るさが読めない。元の色に縁を付けて、どこでも読めるようにする。 */
  #giveUp(): void {
    if (this.#theme === null) return;
    this.#field.assume(this.#theme.ground.scheme === "dark" ? "light" : "dark");
    this.#known = true;
    this.#paint();
  }

  #resetColors(): void {
    for (const name of this.#highlights.keys()) CSS.highlights.delete(name);
    this.#highlights.clear();
    this.#colors.clear();
    this.#sheet.replaceSync("");
  }

  /** 要素ごとに替える色と影の規則。明るい側と暗い側の両方を置く。 */
  #addSides(theme: InkTheme): void {
    const site = currentGround();
    const tokens = getComputedStyle(document.documentElement);
    const add = (selector: string, values: Record<string, string>) =>
      this.#sheet.insertRule(
        `${selector} { ${Object.entries(values)
          .map(([name, value]) => `--${name}: ${value};`)
          .join(" ")} }`
      );
    // 影は塗り方のほうが持つので、元の影は外す。設定はルートの style 属性に書くので、それに
    // 勝たせる。塗り分けられないブラウザでは、元の色のまま縁だけを付ける。
    add(`html[${ROOT_ATTRIBUTE}]`, {
      "editor-text-shadow": `${this.#supported ? "none" : edgeShadow(theme.ground.bg)} !important`,
    });
    this.#sheet.insertRule(
      "[data-ink] { text-shadow: var(--editor-text-shadow); }"
    );
    for (const ink of ["light", "dark"] as const) {
      const values: Record<string, string> = { bg: groundFor(ink, site).bg };
      for (const token of PART_TOKENS) {
        const color = tokens.getPropertyValue(`--${token}`).trim();
        values[token] = inkColor(
          HEX_COLOR.test(color) ? color : site.fg,
          ink,
          site
        );
      }
      for (const part of ["cursor", "selection", "current-line"]) {
        values[`editor-${part}-bg`] = `var(--editor-${part}-${ink})`;
      }
      const side = { blur: theme.blur, ground: site };
      values["editor-text-shadow"] = shadowFor(ink, false, side);
      add(`[data-ink="${ink}"]`, values);
      add(`[data-ink="${ink}"][data-ink-edge]`, {
        "editor-text-shadow": shadowFor(ink, true, side),
      });
      // 絵のボタンには文字の影が効かないので、同じ太さの縁を絵の形に付ける。
      const edge = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]
        .map(([x, y]) => `drop-shadow(${x}px ${y}px 0 ${values.bg})`)
        .join(" ");
      this.#sheet.insertRule(
        `[data-ink="${ink}"][data-ink-edge] svg { filter: ${edge}; }`
      );
    }
  }

  #paint(): void {
    if (this.#theme === null || !this.#known) return;
    const stage = this.#options.stage.getBoundingClientRect();
    if (stage.width === 0 || stage.height === 0) return;
    // 並べた表示では、作品に重なるものと、ページの地に載るものが混ざる。
    const overArt = (box: DOMRect) => {
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return (
        box.width > 0 &&
        box.height > 0 &&
        x >= stage.left &&
        x <= stage.right &&
        y >= stage.top &&
        y <= stage.bottom
      );
    };
    const styleAt = (x: number, y: number) =>
      this.#field.styleAt(
        this.#field.cellAt(
          (x - stage.left) / stage.width,
          (y - stage.top) / stage.height
        )
      );
    if (this.#supported) this.#paintText(styleAt, overArt);
    this.#paintParts(styleAt, overArt);
  }

  #paintText(
    styleAt: (x: number, y: number) => number,
    overArt: (box: DOMRect) => boolean
  ): void {
    const painted = new Map<string, StaticRange[]>();
    for (const { node, start, end } of this.#options.pieces()) {
      const parent = node.parentElement;
      if (parent === null) continue;
      this.#range.setStart(node, start);
      this.#range.setEnd(node, end);
      const box = this.#range.getBoundingClientRect();
      if (!overArt(box)) continue;
      const color = this.#colorOf(parent);
      const y = box.top + box.height / 2;
      for (const run of inkRuns(node.data.slice(start, end), (share) =>
        styleAt(box.left + box.width * share, y)
      )) {
        const name = `ink-${run.style}-${color}`;
        const range = new StaticRange({
          startContainer: node,
          startOffset: start + run.start,
          endContainer: node,
          endOffset: start + run.end,
        });
        const ranges = painted.get(name);
        if (ranges) ranges.push(range);
        else painted.set(name, [range]);
      }
    }
    for (const [name, highlight] of this.#highlights) {
      if (!painted.has(name)) highlight.clear();
    }
    for (const [name, ranges] of painted) {
      const highlight = this.#highlight(name);
      highlight.clear();
      for (const range of ranges) highlight.add(range);
    }
  }

  #paintParts(
    styleAt: (x: number, y: number) => number,
    overArt: (box: DOMRect) => boolean
  ): void {
    const seen = new Set<HTMLElement>();
    for (const element of this.#options.parts?.() ?? []) {
      const box = element.getBoundingClientRect();
      if (!overArt(box)) continue;
      seen.add(element);
      this.#inked.add(element);
      const samples = Math.max(3, Math.min(24, Math.round(box.width / 16)));
      let dark = 0;
      let edge = 0;
      for (let i = 0; i < samples; i++) {
        const style = styleAt(
          box.left + (box.width * (i + 0.5)) / samples,
          box.top + box.height / 2
        );
        if (inkOf(style) === "dark") dark++;
        if (hasEdge(style)) edge++;
      }
      const ink = dark * 2 > samples ? "dark" : "light";
      if (element.dataset.ink !== ink) element.dataset.ink = ink;
      // 1 つの部品は 1 色なので、合わない所が混ざるときも縁で読ませる。
      element.toggleAttribute(
        "data-ink-edge",
        edge > 0 || (dark > 0 && dark < samples)
      );
    }
    for (const element of this.#inked) {
      if (seen.has(element)) continue;
      clearInk(element);
      this.#inked.delete(element);
    }
  }

  /** 元の配色での色 (`rrggbb`)。色は class で決まるので、class ごとに 1 度だけ聞く。 */
  #colorOf(element: Element): string {
    const key = element.className;
    let color = this.#colors.get(key);
    if (color === undefined) {
      const parsed = parseComputedColor(getComputedStyle(element).color);
      color = (parsed?.hex ?? this.#theme!.ground.fg).slice(1);
      this.#colors.set(key, color);
    }
    return color;
  }

  /** 塗り方 1 つ分。初めて使うときに規則を足す。 */
  #highlight(name: string): Highlight {
    const known = this.#highlights.get(name);
    if (known) return known;
    const theme = this.#theme!;
    const [, style, color] = name.split("-");
    const ink = inkOf(Number(style));
    this.#sheet.insertRule(
      `::highlight(${name}) { color: ${inkColor(`#${color}`, ink, theme.ground)}; text-shadow: ${shadowFor(ink, hasEdge(Number(style)), theme)}; }`
    );
    const highlight = new Highlight();
    this.#highlights.set(name, highlight);
    CSS.highlights.set(name, highlight);
    return highlight;
  }
}

/** 縁とぼかし。どちらも文字の反対側の色にする。 */
function shadowFor(
  ink: Ink,
  edge: boolean,
  theme: Pick<InkTheme, "blur" | "ground">
): string {
  const opposite = groundFor(ink, theme.ground).bg;
  const blurred = `0 0 ${theme.blur}px ${opposite}`;
  const shadows = [
    ...(edge ? [edgeShadow(opposite)] : []),
    ...(theme.blur > 0 ? [blurred, blurred] : []),
  ];
  return shadows.join(", ") || "none";
}

function clearInk(element: HTMLElement): void {
  delete element.dataset.ink;
  delete element.dataset.inkEdge;
}

/** 要素の中の文字を、並びとして返す。1 行に収まる要素に使う。 */
export function* textPieces(element: Element): Generator<TextPiece> {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.trim() !== "") yield { node, start: 0, end: node.length };
  }
}

/** 折り返さない `<pre>` (中身は文字だけ) の、見えている行。 */
export function* visibleLines(pre: HTMLElement): Generator<TextPiece> {
  const node = pre.firstChild;
  if (!(node instanceof Text) || pre.clientHeight === 0) return;
  const style = getComputedStyle(pre);
  const height = Number.parseFloat(style.lineHeight);
  const first = Math.floor(pre.scrollTop / height) - 1;
  const last = Math.ceil((pre.scrollTop + pre.clientHeight) / height) + 1;
  let start = 0;
  for (let line = 0; line <= last && start < node.length; line++) {
    const next = node.data.indexOf("\n", start);
    const end = next === -1 ? node.length : next;
    if (line >= first && end > start) yield { node, start, end };
    start = end + 1;
  }
}
