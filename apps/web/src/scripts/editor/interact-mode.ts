/**
 * 操作モード (#178 / ADR 0031)。
 *
 * 編集画面は実行キャンバスの全面に透過エディタを重ねる (要件 3.1)。マウスの**移動**は
 * 合成イベントとしてスケッチへ渡しているが (ADR 0028)、クリックとキー入力はコードを
 * 書く操作なのでエディタに残している。スケッチを操作したいときは、このモードで
 * エディタを一時的に退ける。
 *
 * - 入り方・戻り方: 操作列の「編集 / 操作」の切り替えと ⌘/Ctrl + `\` (JIS は ¥)。
 *   切り替えは**押した側のモードへ移る** (今いる側を押しても何も起きない)。近道は
 *   入るのも戻るのも同じキー
 * - 見せ方: 透過エディタは薄く残し (クリックは下へ通す)、画面の縁に差し色の枠を
 *   出す。文言の帯は出さない — コードに重なり、戻る口が 2 つに割れるため
 * - 入ったらスケッチへフォーカスを渡す。戻ったらエディタへ返す
 *
 * 状態の正本はこのクラスで、画面には `html[data-interact]` として出す (見た目は
 * styles/interact-mode.css)。何を渡し・何を止めるか (フォーカス・マウスの中継) は
 * ページ側が `onEnter` / `onExit` で受け持つ。
 */

import "../../styles/interact-mode.css";

import { makeToolbarButton } from "../ui/toolbar-button";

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

export class InteractMode {
  readonly #options: InteractModeOptions;
  readonly #editButton: HTMLButtonElement;
  readonly #interactButton: HTMLButtonElement;
  #active = false;

  constructor(host: HTMLElement, options: InteractModeOptions) {
    this.#options = options;
    const keys = shortcutLabel();

    // 2 つで 1 つの切り替え。どちらも他の操作列ボタンと同じ見た目に乗せ、
    // 選ばれている側を押下表示 (`.is-active`) にする。
    const group = document.createElement("div");
    group.className = "mode-switch";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "モード");

    this.#editButton = makeToolbarButton({
      id: "mode-edit",
      icon: "code",
      label: `コードを編集する (${keys})`,
      onClick: () => this.exit(),
    });
    this.#interactButton = makeToolbarButton({
      id: "mode-interact",
      icon: "pointer",
      label: `スケッチを操作する (${keys})`,
      onClick: () => this.enter(),
    });

    group.appendChild(this.#editButton);
    group.appendChild(this.#interactButton);
    host.appendChild(group);
    this.#render(false);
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
    for (const [button, selected] of [
      [this.#editButton, !active],
      [this.#interactButton, active],
    ] as const) {
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("is-active", selected);
    }
  }
}
