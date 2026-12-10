/**
 * 書いている間は上端の帯を沈める (ADR 0077 決定 2)。
 *
 * 帯 (ADR 0069 決定 4) の操作は、コードを打っている間は押さない。目の端に残り続けると
 * 作品とコードから注意を引くので、エディタに打ち始めたら帯ごと薄くし、手が帯へ向かう
 * 気配 (ポインタが動く・押す・キーボードで帯に入る) で戻す。
 *
 * - 沈む: エディタへの打鍵。**修飾キー付きのショートカットでは沈めない** — ⌘S や ⌘\ は
 *   帯の状態 (保存・表示モード) を変える操作で、結果を帯で見たいはずだから
 * - 戻る: ポインタが**画面上で実際に動いた**とき・押したとき・帯にフォーカスが入ったとき。
 *   Chrome はスクロールで下の要素が入れ替わると、座標の変わらない mousemove を合成する。
 *   打鍵でエディタが送られるたびに戻ってしまわないよう、座標を比べる (`pointerMoved`)
 *
 * 沈んでいても帯は押せる (乗せる前に動くので、押す時には戻っている)。
 * 状態の正本はこのクラスで、画面には `html[data-bar-quiet]` として出す (見た目は
 * edit.astro の帯の style。モーション低減は styles/editor-chrome.css の全体規則が止める)。
 */

export interface ScreenPoint {
  readonly screenX: number;
  readonly screenY: number;
}

/** ポインタが前回から画面上で動いたか。初めての位置は「動いた」と数えない。 */
export function pointerMoved(
  previous: ScreenPoint | null,
  next: ScreenPoint
): boolean {
  if (previous === null) return false;
  return previous.screenX !== next.screenX || previous.screenY !== next.screenY;
}

export interface KeyLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);

/** その打鍵で帯を沈めるか。書く手の動きだけを拾い、ショートカットは除く。 */
export function quietsBar(event: KeyLike): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  return !MODIFIER_KEYS.has(event.key);
}

export interface QuietBarOptions {
  /** 打鍵を拾う所 (透過エディタの器)。 */
  readonly editorHost: HTMLElement;
  /** 沈める帯。ここにフォーカスが入ると戻る。 */
  readonly bar: HTMLElement;
}

export class QuietBar {
  readonly #root = document.documentElement;
  readonly #abort = new AbortController();
  #quiet = false;
  #lastPointer: ScreenPoint | null = null;

  constructor(options: QuietBarOptions) {
    const signal = this.#abort.signal;
    // Monaco が打鍵を受けて伝播を止めることがあるので、捕捉の段で拾う。
    options.editorHost.addEventListener(
      "keydown",
      (event) => {
        if (quietsBar(event)) this.quiet();
      },
      { capture: true, signal }
    );
    window.addEventListener(
      "pointermove",
      (event) => {
        const point = { screenX: event.screenX, screenY: event.screenY };
        if (pointerMoved(this.#lastPointer, point)) this.wake();
        this.#lastPointer = point;
      },
      { passive: true, signal }
    );
    window.addEventListener("pointerdown", () => this.wake(), {
      capture: true,
      signal,
    });
    options.bar.addEventListener("focusin", () => this.wake(), { signal });
    this.#render();
  }

  get quietNow(): boolean {
    return this.#quiet;
  }

  quiet(): void {
    if (this.#quiet) return;
    this.#quiet = true;
    this.#render();
  }

  wake(): void {
    if (!this.#quiet) return;
    this.#quiet = false;
    this.#render();
  }

  dispose(): void {
    this.#abort.abort();
    this.#quiet = false;
    this.#render();
  }

  #render(): void {
    this.#root.dataset.barQuiet = String(this.#quiet);
  }
}
