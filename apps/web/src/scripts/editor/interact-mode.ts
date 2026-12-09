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
 * - 見せ方: 透過エディタは薄く残し (クリックは下へ通す)、上端の帯のすぐ下に
 *   「操作モード」と戻り方を書いた帯を出す (ADR 0069 決定 6)。帯は読ませるだけで
 *   押す所を持たない — 戻る導線は表示モードの切り替えと ⌘\ の 2 つのまま
 * - 入ったらスケッチへフォーカスを渡す。戻ったらエディタへ返す
 *
 * 状態の正本はこのクラスで、画面には `html[data-interact]` として出す (見た目は
 * styles/interact-mode.css)。何を渡し・何を止めるか (フォーカス・マウスの中継・
 * 表示モードの切り替えの表示) はページ側が `onEnter` / `onExit` で受け持つ。
 */

import "../../styles/interact-mode.css";

import { viewModeShortcuts } from "./view-mode";

export interface InteractModeOptions {
  /**
   * 操作モードの帯を置く所。帯はここに 1 度だけ作り、出し入れは CSS
   * (`html[data-interact]`) が受け持つ。
   */
  readonly bannerHost?: HTMLElement;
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
    if (options.bannerHost !== undefined) {
      options.bannerHost.appendChild(interactBanner());
    }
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

/**
 * 操作モードの帯 (ADR 0069 決定 6)。
 *
 * 画面の縁の枠だけでは何のモードか分からなかったので、文字で示す。押す所は持たない
 * (戻る導線を帯と操作列の 2 か所に割らない — ADR 0031 の補足)。状態の読み上げは
 * 表示モードの切り替え (押下状態) が受け持つので、帯は支援技術から外さないが
 * ライブリージョンにもしない (切り替えのたびに二重に読ませない)。
 */
function interactBanner(): HTMLElement {
  const banner = document.createElement("p");
  banner.id = "interact-banner";
  banner.className = "interact-banner";
  const title = document.createElement("strong");
  title.textContent = "操作モード";
  banner.replaceChildren(
    title,
    document.createTextNode(
      ` — 作品をクリック・キーで操作できます。${viewModeShortcuts().interact} で編集に戻る`
    )
  );
  return banner;
}
