/**
 * 消えると困る状態を知らせる、エディタの帯 (#586)。
 *
 * 出来事の報告はトースト (`toast.ts`)、ホバーで読めれば足りる条件は警告アイコン
 * (`warning-indicator.ts`) が受け持つ。帯にするのは、その状態が続く間は読める形で出し続ける
 * 必要があるもの。いつ出し入れするかは呼び出し側が決める。
 *
 * 置き場はエディタの `#frozen-host` (凍結・古い下書き・保存の食い違いの帯と同じ)。ほかの帯と
 * 同時に出れば縦に積まれる。
 */

import "../../styles/notice-banner.css";

export interface NoticeBannerOptions {
  readonly id: string;
  readonly message: string;
  /** `warn` は直すまで続く困りごと、`info` は知っておけば済むこと。 */
  readonly tone: "warn" | "info";
}

export class NoticeBanner {
  readonly #banner: HTMLParagraphElement;

  constructor(host: HTMLElement, options: NoticeBannerOptions) {
    // 読み上げの領域は先に置いておき、中の帯を出し入れする。領域ごと隠すと、出したときに
    // 読み上げられないことがある。
    const region = document.createElement("div");
    region.className = "notice-banner-region";
    region.setAttribute("role", "status");

    this.#banner = document.createElement("p");
    this.#banner.className = "notice-banner";
    this.#banner.id = options.id;
    this.#banner.dataset.tone = options.tone;
    this.#banner.textContent = options.message;
    this.#banner.hidden = true;

    region.appendChild(this.#banner);
    host.appendChild(region);
  }

  show(): void {
    this.#banner.hidden = false;
  }

  hide(): void {
    this.#banner.hidden = true;
  }
}
