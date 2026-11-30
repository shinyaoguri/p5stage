/**
 * 操作モード (#178 / ADR 0031)。
 *
 * 編集画面は実行キャンバスの全面に透過エディタを重ねる (要件 3.1)。マウスの**移動**は
 * 合成イベントとしてスケッチへ渡しているが (ADR 0028)、クリックとキー入力はコードを
 * 書く操作なのでエディタに残している。スケッチを操作したいときは、このモードで
 * エディタを一時的に退ける。
 *
 * - 入り方・戻り方: 操作列のボタンと ⌘/Ctrl + `\` (JIS は ¥)。入るのも戻るのも同じ
 * - 見せ方: 透過エディタは薄く残し (クリックは下へ通す)、上端に帯を出す。帯にも
 *   戻るボタンを置く (古いランナーで中継が効かないときの逃げ道にもなる)
 * - 入ったらスケッチへフォーカスを渡す。戻ったらエディタへ返す
 *
 * 状態の正本はこのクラスで、画面には `html[data-interact]` として出す (見た目は
 * styles/interact-mode.css)。何を渡し・何を止めるか (フォーカス・マウスの中継) は
 * ページ側が `onEnter` / `onExit` で受け持つ。
 */

import "../../styles/interact-mode.css";

import { makeToolbarButton, setToolbarButtonLabel } from "../ui/toolbar-button";

export interface InteractModeOptions {
  /** 入った。スケッチへフォーカスを渡す。 */
  onEnter(): void;
  /** 戻った。エディタへフォーカスを返す。 */
  onExit(): void;
}

/** 近道の表記。mac は ⌘、それ以外は Ctrl。 */
function shortcutLabel(): string {
  return navigator.userAgent.includes("Macintosh") ? "⌘\\" : "Ctrl+\\";
}

const ENTER_LABEL = "スケッチを操作する";
const EXIT_LABEL = "編集に戻る";

export class InteractMode {
  readonly #options: InteractModeOptions;
  readonly #button: HTMLButtonElement;
  readonly #band: HTMLElement;
  #active = false;

  constructor(
    buttonHost: HTMLElement,
    bandHost: HTMLElement,
    options: InteractModeOptions
  ) {
    this.#options = options;
    const keys = shortcutLabel();

    this.#button = makeToolbarButton({
      id: "interact",
      icon: "pointer",
      label: `${ENTER_LABEL} (${keys})`,
      onClick: () => this.toggle(),
    });
    this.#button.setAttribute("aria-pressed", "false");
    buttonHost.appendChild(this.#button);

    this.#band = document.createElement("div");
    this.#band.className = "interact-band";
    this.#band.id = "interact-band";
    this.#band.setAttribute("role", "status");
    this.#band.hidden = true;

    const message = document.createElement("p");
    message.className = "interact-band-message";
    message.textContent = `操作モード — スケッチをクリック・キーで操作できます。${keys} で編集に戻る`;

    const exit = document.createElement("button");
    exit.type = "button";
    exit.className = "interact-band-action";
    exit.id = "interact-exit";
    exit.textContent = EXIT_LABEL;
    exit.addEventListener("click", () => this.exit());

    this.#band.appendChild(message);
    this.#band.appendChild(exit);
    bandHost.appendChild(this.#band);
  }

  get active(): boolean {
    return this.#active;
  }

  toggle(): void {
    if (this.#active) this.exit();
    else this.enter();
  }

  enter(): void {
    if (this.#active) return;
    this.#render(true);
    this.#options.onEnter();
  }

  exit(): void {
    if (!this.#active) return;
    this.#render(false);
    this.#options.onExit();
  }

  #render(active: boolean): void {
    this.#active = active;
    document.documentElement.dataset.interact = String(active);
    this.#band.hidden = !active;
    this.#button.setAttribute("aria-pressed", String(active));
    this.#button.classList.toggle("is-active", active);
    setToolbarButtonLabel(
      this.#button,
      `${active ? EXIT_LABEL : ENTER_LABEL} (${shortcutLabel()})`
    );
  }
}
