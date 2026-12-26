/**
 * Gist が消えて凍結した作品の知らせ (ADR 0026)。
 *
 * 警告アイコン (#41 の 6) ではなく**帯**にする。凍結は「直すまで続く条件」ではなく
 * **もう直らない**状態で、利用者に残された次の一手 (新しいスケッチとして持ち出す) を
 * 押せる形で出す必要がある。ホバーしないと読めない場所に置くと、なぜ打てないのか
 * 分からないまま止まる。
 *
 * 凍結した作品の未保存の変更は下書きにしか残らないが、下書きは作品ごとに持つので
 * (#168)、別の作品を開いても消えない (30 日は残る)。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import "../../styles/frozen-banner.css";

const t = savingMessages(pageLocale());

export interface FrozenBannerOptions {
  /** 「この中身で新しいスケッチを作る」が押された。 */
  onContinue(): void;
  /** 「届いていない版を取り出す」が押された (#1226)。 */
  onExport(): void;
  /** 「この作品を削除」が押された (確認は呼び出し側が出す)。 */
  onDelete(): void;
}

export class FrozenBanner {
  readonly #root: HTMLElement;
  readonly #export: HTMLButtonElement;

  constructor(host: HTMLElement, options: FrozenBannerOptions) {
    this.#root = document.createElement("div");
    this.#root.className = "frozen-banner";
    this.#root.id = "frozen-banner";
    this.#root.setAttribute("role", "status");
    this.#root.hidden = true;

    const message = document.createElement("p");
    message.className = "frozen-banner-message";
    message.textContent = t.frozenBanner;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "frozen-banner-action";
    button.id = "frozen-continue";
    button.textContent = t.continueInNew;
    button.addEventListener("click", () => options.onContinue());

    // Gist に届かないまま残った版があるときだけ出す。消すより前に、取り出せることを読ませる。
    this.#export = document.createElement("button");
    this.#export.type = "button";
    this.#export.className = "frozen-banner-action";
    this.#export.id = "frozen-export";
    this.#export.textContent = t.exportUnsent;
    this.#export.hidden = true;
    this.#export.addEventListener("click", () => options.onExport());

    // 持ち出すのが主、消すのは従。並びもその順にする。
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "frozen-banner-action frozen-banner-delete";
    remove.id = "frozen-delete";
    remove.textContent = t.deleteSketch;
    remove.addEventListener("click", () => options.onDelete());

    this.#root.appendChild(message);
    this.#root.appendChild(button);
    this.#root.appendChild(this.#export);
    this.#root.appendChild(remove);
    host.appendChild(this.#root);
  }

  show(): void {
    this.#export.hidden = true;
    this.#root.hidden = false;
  }

  /** Gist に届かないまま残った版の数。あるときだけ、取り出すボタンを出す。 */
  setUnsent(count: number): void {
    this.#export.hidden = count === 0;
  }

  hide(): void {
    this.#root.hidden = true;
  }
}
