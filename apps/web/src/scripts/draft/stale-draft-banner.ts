/**
 * 古い版から書いた下書きの知らせ (#168)。
 *
 * 作品を開いたとき、下書きを書き始めた版より作品が進んでいた (別の端末で保存した・
 * ライブ同期の先で進んだ) ら、エディタは**作品の新しい版で開く**。下書きは黙って
 * 上書きもしないし、黙って捨てもしない。ここで「復元する」か「捨てる」かを選ばせる。
 *
 * トーストではなく**帯**にする。選ぶまで下書きは残っており、押せる形で出し続ける
 * 必要がある (凍結の帯と同じ理由 — frozen-banner.ts)。
 *
 * 選ばずに編集を始めると、下書きの置き場 (作品ごとに 1 つ) は今の編集で書き替わる。
 * それも帯で言う (黙って置き換えない)。復元は帯を閉じるまで手元のコピーから行える。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import "../../styles/stale-draft-banner.css";

const t = savingMessages(pageLocale());

export interface StaleDraftBannerOptions {
  /** 「下書きを復元」が押された。 */
  onRestore(): void;
  /** 「下書きを捨てる」が押された。 */
  onDiscard(): void;
}

export class StaleDraftBanner {
  readonly #root: HTMLElement;
  readonly #message: HTMLParagraphElement;

  constructor(host: HTMLElement, options: StaleDraftBannerOptions) {
    this.#root = document.createElement("div");
    this.#root.className = "stale-draft-banner";
    this.#root.id = "stale-draft-banner";
    this.#root.setAttribute("role", "status");
    this.#root.hidden = true;

    this.#message = document.createElement("p");
    this.#message.className = "stale-draft-banner-message";

    const restore = document.createElement("button");
    restore.type = "button";
    restore.className = "stale-draft-banner-action";
    restore.id = "stale-draft-restore";
    restore.textContent = t.restoreDraft;
    restore.addEventListener("click", () => options.onRestore());

    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "stale-draft-banner-action stale-draft-banner-discard";
    discard.id = "stale-draft-discard";
    discard.textContent = t.discardDraft;
    discard.addEventListener("click", () => options.onDiscard());

    this.#root.appendChild(this.#message);
    this.#root.appendChild(restore);
    this.#root.appendChild(discard);
    host.appendChild(this.#root);
  }

  /** 下書きを書いた時刻を添えて出す。 */
  show(savedAtText: string): void {
    this.#message.textContent = t.staleDraft(savedAtText);
    this.#root.hidden = false;
  }

  hide(): void {
    this.#root.hidden = true;
  }
}
