/**
 * 操作モード (#178 / ADR 0031)。
 *
 * 編集画面は実行キャンバスの全面に透過エディタを重ねる (要件 3.1)。マウスの**移動**は
 * 合成イベントとしてスケッチへ渡しているが (ADR 0028)、クリックとキー入力はコードを
 * 書く操作なのでエディタに残している。スケッチを操作したいときは、このモードで
 * エディタを一時的に退ける。
 *
 * - 入り方・戻り方: 操作列の表示モード (「重ね・編集 / 重ね・操作 / 分割」の 3 択 —
 *   #312) と ⌘/Ctrl + `\` (JIS は ¥)。ショートカットは入るのも戻るのも同じキー。
 *   切り替えの部品は edit.astro が組み立てる (分割表示と 1 つの切り替えにまとめるため)
 * - 見せ方: 透過エディタは薄く残し (クリックは下へ通す)、画面の縁に差し色の枠を
 *   出す。文言の帯は出さない — コードに重なり、戻る導線が 2 つに割れるため
 * - 入ったらスケッチへフォーカスを渡す。戻ったらエディタへ返す
 *
 * 状態の正本はこのクラスで、画面には `html[data-interact]` として出す (見た目は
 * styles/interact-mode.css)。何を渡し・何を止めるか (フォーカス・マウスの中継・
 * 表示モードの切り替えの表示) はページ側が `onEnter` / `onExit` で受け持つ。
 */

import "../../styles/interact-mode.css";

export interface InteractModeOptions {
  /** 入った。スケッチへフォーカスを渡す。 */
  onEnter(): void;
  /** 戻った。エディタへフォーカスを返す。 */
  onExit(): void;
}

export class InteractMode {
  readonly #options: InteractModeOptions;
  #active = false;

  constructor(options: InteractModeOptions) {
    this.#options = options;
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
  }
}
