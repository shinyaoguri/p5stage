/**
 * 書いている間は上端の帯を透かす (ADR 0077 決定 2 / ADR 0097 決定 2-3)。
 *
 * 帯 (ADR 0069 決定 4) の操作は、コードを打っている間は押さない。目の端に残り続けると
 * 作品とコードから注意を引くので、エディタに打ち始めたら帯の地を消して中身を薄くし、
 * 手が帯へ向かったら戻す。
 *
 * - 沈む: エディタへの打鍵。**修飾キー付きのショートカットでは沈めない** — ⌘S や ⌘\ は
 *   帯の状態 (保存・表示モード) を変える操作で、結果を帯で見たいはずだから
 * - 戻る: ポインタが**帯に**乗ったとき・帯を押したとき・帯にフォーカスが入ったとき。
 *   実行面はウィンドウ全体に敷いてある (ADR 0097 決定 1) ので、画面のどこでもポインタが
 *   動けば戻す形 (ADR 0077) だと、作品の上でマウスを動かしただけで墨の地が作品の上端に
 *   戻ってしまう
 *
 * 沈んでいても帯は押せる (乗せた時点で戻る)。
 * 状態の正本はこのクラスで、画面には `html[data-bar-quiet]` として出す (見た目は
 * edit.astro の帯の style。モーション低減は styles/editor-chrome.css の全体規則が止める)。
 */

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
  /** 沈める帯。ここにポインタが乗る・押される・フォーカスが入ると戻る。 */
  readonly bar: HTMLElement;
  readonly tools?: Iterable<HTMLElement>;
  readonly root?: HTMLElement;
}

export class QuietBar {
  readonly #root: HTMLElement;
  readonly #abort = new AbortController();
  #quiet = false;

  constructor(options: QuietBarOptions) {
    this.#root = options.root ?? document.documentElement;
    const signal = this.#abort.signal;
    // Monaco が打鍵を受けて伝播を止めることがあるので、捕捉の段で拾う。
    options.editorHost.addEventListener(
      "keydown",
      (event) => {
        if (quietsBar(event)) this.quiet();
      },
      { capture: true, signal }
    );
    const wake = () => this.wake();
    // メニューが消えたときの pointerenter は、手が動かなくても届く。
    for (const area of [options.bar, ...(options.tools ?? [])]) {
      area.addEventListener("pointermove", wake, { signal });
      area.addEventListener("pointerdown", wake, { signal });
      area.addEventListener("focusin", wake, { signal });
    }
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
