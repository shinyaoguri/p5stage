/**
 * 作品・面・出力の絵を拡大して動かす (#1455)。見る倍率だけを変え、設定には触らない。
 *
 * 絵の枠を CSS の大きさで広げるので、つまみの見た目の大きさは変わらず、引いた距離の計算も
 * (枠の今の大きさから求めるので) そのまま合う。
 */
import type { Point, Size } from "@p5stage/shared";

/** 倍率と、枠の中心が真ん中からずれている分 (CSS の画素)。 */
export interface View extends Point {
  readonly scale: number;
}

export const WHOLE: View = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 8;
/** ボタンとキー 1 回の倍率。 */
const STEP = 1.5;
/** 矢印キー 1 回で動かす、見えている所に対する割合。 */
const PAN = 0.15;

/** 見えている所の真ん中に、枠のどこかが必ず来るように留める。全体が見える倍率では、真ん中に戻す。 */
export function settled({ scale, x, y }: View, whole: Size): View {
  if (scale <= 1) return WHOLE;
  const within = (at: number, edge: number) =>
    Math.min(Math.max(at, (-edge * scale) / 2), (edge * scale) / 2);
  return { scale, x: within(x, whole.width), y: within(y, whole.height) };
}

/** `at` (真ん中からの位置) の下にあるものを動かさずに、`by` 倍する。`whole` は等倍の枠の大きさ。 */
export function zoomed(view: View, by: number, at: Point, whole: Size): View {
  const scale = Math.min(Math.max(view.scale * by, 1), MAX_ZOOM);
  const ratio = scale / view.scale;
  return settled(
    {
      scale,
      x: at.x - (at.x - view.x) * ratio,
      y: at.y - (at.y - view.y) * ratio,
    },
    whole
  );
}

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: 1, y: 0 },
  ArrowRight: { x: -1, y: 0 },
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
};

/** 引くと配置が動く、つまみと枠。 */
const GRABBABLE = "button, polygon";

export class ZoomView {
  readonly #frame: HTMLElement;
  readonly #box: HTMLElement;
  readonly #tools: HTMLElement;
  /** 押している指とポインタの、前の位置。 */
  readonly #held = new Map<number, Point>();
  #view = WHOLE;
  #shown = "";

  /** `frame` は見える範囲、`box` は中の枠。`frame` の中に `ZoomTools.astro` を置いておく。 */
  constructor(frame: HTMLElement, box: HTMLElement) {
    this.#frame = frame;
    this.#box = box;
    this.#tools = frame.querySelector<HTMLElement>("[data-zoom-tools]")!;
    this.#connect();
    this.#apply();
  }

  /** 見ているものが替わったら、全体の表示に戻す。 */
  show(what: string): void {
    if (what === this.#shown) return;
    this.#shown = what;
    this.#set(WHOLE);
  }

  get #whole(): Size {
    const { width, height } = this.#box.getBoundingClientRect();
    const { scale } = this.#view;
    return { width: width / scale, height: height / scale };
  }

  /** ポインタの位置を、見えている所の真ん中から測る。 */
  #at({ clientX, clientY }: MouseEvent): Point {
    const { left, top, width, height } = this.#frame.getBoundingClientRect();
    return { x: clientX - left - width / 2, y: clientY - top - height / 2 };
  }

  #set(view: View): void {
    this.#view = view;
    this.#apply();
  }

  #zoom(by: number, at: Point = { x: 0, y: 0 }): void {
    this.#set(zoomed(this.#view, by, at, this.#whole));
  }

  #pan(by: Point): void {
    const { scale, x, y } = this.#view;
    this.#set(settled({ scale, x: x + by.x, y: y + by.y }, this.#whole));
  }

  #apply(): void {
    const { scale, x, y } = this.#view;
    const { style } = this.#box;
    style.setProperty("--zoom", String(scale));
    style.translate = `${x}px ${y}px`;
    this.#button("fit").textContent = `${Math.round(scale * 100)}%`;
    // disabled にすると、押したボタンからフォーカスが外れ、続けて矢印キーを使えない。
    for (const [name, idle] of [
      ["fit", scale === 1],
      ["out", scale === 1],
      ["in", scale === MAX_ZOOM],
    ] as const)
      this.#button(name).setAttribute("aria-disabled", String(idle));
  }

  #button(name: string): HTMLButtonElement {
    return this.#tools.querySelector(`[data-zoom="${name}"]`)!;
  }

  #connect(): void {
    const frame = this.#frame;
    this.#button("in").addEventListener("click", () => this.#zoom(STEP));
    this.#button("out").addEventListener("click", () => this.#zoom(1 / STEP));
    this.#button("fit").addEventListener("click", () => this.#set(WHOLE));
    this.#tools.addEventListener("keydown", (event) => {
      const by = ARROWS[event.key];
      if (by === undefined || this.#view.scale === 1) return;
      // 配置を動かすキーにしない。
      event.preventDefault();
      event.stopPropagation();
      const { width, height } = frame.getBoundingClientRect();
      this.#pan({ x: by.x * width * PAN, y: by.y * height * PAN });
    });
    frame.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        // トラックパッドのピンチは、Ctrl を押したホイールとして、小さな値で届く。
        const speed = event.ctrlKey ? 0.01 : 0.0015;
        this.#zoom(Math.exp(-event.deltaY * speed), this.#at(event));
      },
      { passive: false }
    );
    // Tab で移ったつまみが見えていなければ、見える所まで動かす。
    this.#box.addEventListener("focusin", ({ target }) => {
      const handle = target as Element;
      // 押して選んだつまみは動かさない。引き始めの位置がずれる。
      if (this.#view.scale === 1 || !handle.matches(":focus-visible")) return;
      const at = handle.getBoundingClientRect();
      const view = frame.getBoundingClientRect();
      const miss = (low: number, high: number, from: number, to: number) =>
        low < from || high > to ? (from + to - low - high) / 2 : 0;
      this.#pan({
        x: miss(at.left, at.right, view.left, view.right),
        y: miss(at.top, at.bottom, view.top, view.bottom),
      });
    });
    this.#connectPointers();
  }

  /** 何も無い所を引く・中ボタンか Alt を押して引く・2 本の指で動かす。 */
  #connectPointers(): void {
    const frame = this.#frame;
    const held = this.#held;
    const end = (event: PointerEvent) => held.delete(event.pointerId);
    // つまみと枠より先に受け取り、動かすと決めたものは渡さない。
    const first = { capture: true };
    frame.addEventListener(
      "pointerdown",
      (event) => {
        const target = event.target as Element;
        if (this.#tools.contains(target)) return;
        const forced =
          event.button === 1 || (event.button === 0 && event.altKey);
        const free = event.button === 0 && target.closest(GRABBABLE) === null;
        if (!forced && !free && held.size === 0) return;
        event.preventDefault();
        event.stopPropagation();
        held.set(event.pointerId, this.#at(event));
        frame.setPointerCapture(event.pointerId);
      },
      first
    );
    frame.addEventListener("pointermove", (event) => {
      const from = held.get(event.pointerId);
      if (from === undefined) return;
      const to = this.#at(event);
      const other = [...held].find(([id]) => id !== event.pointerId)?.[1];
      held.set(event.pointerId, to);
      if (other === undefined) {
        this.#pan({ x: to.x - from.x, y: to.y - from.y });
        return;
      }
      const apart = (a: Point) => Math.hypot(a.x - other.x, a.y - other.y);
      const middle = (a: Point) => ({
        x: (a.x + other.x) / 2,
        y: (a.y + other.y) / 2,
      });
      const [before, after] = [middle(from), middle(to)];
      this.#pan({ x: after.x - before.x, y: after.y - before.y });
      this.#zoom(apart(to) / Math.max(apart(from), 1), after);
    });
    for (const name of ["pointerup", "pointercancel"] as const)
      frame.addEventListener(name, end);
  }
}
