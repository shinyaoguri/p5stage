/**
 * 保存が別のタブ・GitHub の保存と食い違った知らせ (#664)。
 *
 * 編集元の版より作品が進んでいると、保存は書き込まずに断られる (`revision_conflict`)。
 * 古い版の上の一式をそのまま送ると、その後に足されたファイルが消えるため。手元の編集は
 * 残っており、ここで「最新の版と合わせる」(3-way で混ぜてエディタへ戻す) を選ばせる。
 * 合わせる前に何が変わったかを見たい人には、最新の版を別のタブで開かせる。
 *
 * トーストではなく**帯**にする。合わせるまで保存は止まったままで、押せる形で出し続ける
 * 必要がある (凍結・古い下書きの帯と同じ理由)。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import "../../styles/save-conflict-banner.css";

const t = savingMessages(pageLocale());

export interface SaveConflictBannerOptions {
  /** 「最新の版と合わせる」が押された。終わるまでボタンは押せない。 */
  onMerge(): Promise<void>;
  /** 「最新の版を別のタブで開く」が押された。 */
  onOpenLatest(): void;
}

export class SaveConflictBanner {
  readonly #root: HTMLElement;
  readonly #merge: HTMLButtonElement;

  constructor(host: HTMLElement, options: SaveConflictBannerOptions) {
    this.#root = document.createElement("div");
    this.#root.className = "save-conflict-banner";
    this.#root.id = "save-conflict-banner";
    this.#root.setAttribute("role", "status");
    this.#root.hidden = true;

    const message = document.createElement("p");
    message.className = "save-conflict-banner-message";
    message.textContent = t.conflict;

    this.#merge = document.createElement("button");
    this.#merge.type = "button";
    this.#merge.className = "save-conflict-banner-action";
    this.#merge.id = "save-conflict-merge";
    this.#merge.textContent = t.merge;
    this.#merge.addEventListener("click", () => {
      this.#merge.disabled = true;
      void options.onMerge().finally(() => {
        this.#merge.disabled = false;
      });
    });

    const open = document.createElement("button");
    open.type = "button";
    open.className =
      "save-conflict-banner-action save-conflict-banner-secondary";
    open.id = "save-conflict-open-latest";
    open.textContent = t.openLatest;
    open.addEventListener("click", () => options.onOpenLatest());

    this.#root.appendChild(message);
    this.#root.appendChild(this.#merge);
    this.#root.appendChild(open);
    host.appendChild(this.#root);
  }

  show(): void {
    this.#root.hidden = false;
  }

  hide(): void {
    this.#root.hidden = true;
  }
}
