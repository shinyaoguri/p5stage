/**
 * 作品ページの「共有」(#711 / ADR 0110 決定 2)。部品はエディタと同じ `ShareMenu`。
 *
 * **誰にでも出すのは URL をコピーだけ。** このページの HTML は共有キャッシュに載るので
 * (ADR 0011)、公開範囲の切り替えと「派生を作る」は、作者だと分かってから
 * `sketch-actions.ts` が足す。公開範囲の今の値も HTML からは読まない — 変えた直後の
 * ページは最大 60 秒古い。`no-store` の API の応答を使い、ページの側もそれに合わせて直す。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import type { Visibility } from "../../lib/sketches/sketch";
import {
  visibilityDescription,
  visibilityLabel,
} from "../../lib/sketches/sketch-about";
import { pageLocale } from "../ui/page-locale";
import { makeMenuItem } from "../ui/menu";
import { showToast } from "../ui/toast";
import { ShareMenu } from "./share-menu";
import {
  changeVisibility,
  readListingHold,
  readModerationHold,
  readPublicity,
  type Publicity,
} from "./visibility-change";

const t = sketchMessages(pageLocale());

export class SketchShare {
  readonly #root: HTMLElement;
  readonly #menu: ShareMenu;
  #publicity: Publicity | null = null;
  #listingHold: ReturnType<typeof readListingHold> = null;

  constructor(root: HTMLElement, host: HTMLElement) {
    this.#root = root;
    this.#menu = new ShareMenu(
      host,
      {
        onVisibilityChange: (next) => void this.#change(next),
        onCopied: () => showToast(t.copied, "success"),
        onCopyFailed: (url) => showToast(t.copyFailed(url), "error"),
      },
      { sketchId: root.dataset.sketchId ?? null }
    );
  }

  /** 作者に「派生を作る」を足す。押すと確認が出る (押した瞬間には何も作らない)。 */
  addFork(onClick: () => void): void {
    this.#menu.addItem(
      makeMenuItem({
        id: "sketch-copy-button",
        icon: "fork",
        label: t.forkCreate,
        onClick,
      })
    );
  }

  /**
   * 作者に公開範囲の切り替えを出す。`sketch` は作者への API の応答。
   * 読めない形なら出さない (今の値が分からないまま切り替えさせない)。
   */
  manage(sketch: unknown): void {
    const publicity = readPublicity(sketch);
    if (publicity === null) return;
    this.#publicity = publicity;
    this.#listingHold = readListingHold(sketch);
    this.#menu.update({
      manages: true,
      listingHold: this.#listingHold,
      moderationHold: readModerationHold(sketch),
    });
    this.#show(publicity.visibility);
  }

  async #change(next: Visibility): Promise<void> {
    const sketchId = this.#root.dataset.sketchId;
    if (sketchId === undefined || this.#publicity === null) return;
    const changed = await changeVisibility(
      sketchId,
      next,
      this.#publicity.gistPublic,
      this.#listingHold
    );
    if (!changed) return;
    this.#publicity = { ...this.#publicity, visibility: next };
    this.#show(next);
  }

  #show(visibility: Visibility): void {
    this.#menu.update({ visibility });
    showVisibilityOnPage(this.#root, visibility);
  }
}

/**
 * ページに出ている公開範囲 (帯の札・ドロワーの行と注意) を今の値に合わせる。
 *
 * 読み直しでは済まない — 共有キャッシュに変える前の HTML が残っている。
 */
export function showVisibilityOnPage(
  root: HTMLElement,
  visibility: Visibility
): void {
  root.dataset.visibility = visibility;
  // ライブは公開作品だけ (ADR 0108)。限定公開にしたら印も消す。
  if (visibility === "unlisted" && root.dataset.broadcasting !== undefined) {
    root.dataset.broadcasting = "0";
  }
  for (const note of root.querySelectorAll<HTMLElement>(
    ".sketch-unlisted, .sketch-warning"
  )) {
    note.hidden = visibility === "public";
  }
  const fact = root.querySelector<HTMLElement>("[data-fact='visibility'] span");
  if (fact !== null) {
    fact.textContent = visibilityLabel(visibility, pageLocale());
    fact.title = visibilityDescription(visibility, pageLocale());
  }
}
