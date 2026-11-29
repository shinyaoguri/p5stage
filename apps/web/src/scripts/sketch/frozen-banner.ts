/**
 * Gist が消えて凍結した作品の知らせ (ADR 0026)。
 *
 * 警告アイコン (#41 の 6) ではなく**帯**にする。凍結は「直すまで続く条件」ではなく
 * **もう直らない**状態で、利用者に残された次の一手 (新しいスケッチとして持ち出す) を
 * 押せる形で出す必要がある。ホバーしないと読めない場所に置くと、なぜ打てないのか
 * 分からないまま止まる。
 *
 * 下書きは作品 ID ごとではなく 1 本しか無い (`draft-store.ts`)。凍結した作品の
 * 未保存の変更は**別の作品を開くと上書きされる**ので、それも帯で言う。
 */

import "../../styles/frozen-banner.css";

export interface FrozenBannerOptions {
  /** 「この中身で新しいスケッチを作る」が押された。 */
  onContinue(): void;
  /** 「この作品を削除」が押された (確認は呼び出し側が出す)。 */
  onDelete(): void;
}

export class FrozenBanner {
  readonly #root: HTMLElement;

  constructor(host: HTMLElement, options: FrozenBannerOptions) {
    this.#root = document.createElement("div");
    this.#root.className = "frozen-banner";
    this.#root.id = "frozen-banner";
    this.#root.setAttribute("role", "status");
    this.#root.hidden = true;

    const message = document.createElement("p");
    message.className = "frozen-banner-message";
    message.textContent =
      "GitHub 上で Gist が削除されたため、この作品は編集できません。続けるには、この中身で新しいスケッチを作ってください (別の作品を開くと、ここでの未保存の変更は失われます)。";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "frozen-banner-action";
    button.id = "frozen-continue";
    button.textContent = "この中身で新しいスケッチを作る";
    button.addEventListener("click", () => options.onContinue());

    // 持ち出すのが主、消すのは従。並びもその順にする。
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "frozen-banner-action frozen-banner-delete";
    remove.id = "frozen-delete";
    remove.textContent = "この作品を削除";
    remove.addEventListener("click", () => options.onDelete());

    this.#root.appendChild(message);
    this.#root.appendChild(button);
    this.#root.appendChild(remove);
    host.appendChild(this.#root);
  }

  show(): void {
    this.#root.hidden = false;
  }

  hide(): void {
    this.#root.hidden = true;
  }
}
