/**
 * 帯の「情報」のパネル (components/SketchInfoPanel.astro — #712 / ADR 0110 決定 3) の開け閉め。
 * 作品ページとエディタで共通。
 *
 * パネルはネイティブの `popover` で、JS が無くても開き、Esc と外側のクリックで閉じる。ここが
 * 足すのは、ブラウザがしてくれない次の 3 つだけ:
 *
 * - 開閉ボタンに `aria-expanded` を付ける (popovertarget の開閉は属性に出ない)
 * - 実行 iframe の上を押したら閉じる (この文書にはイベントが来ない)
 * - パネルからドロワーを開いたら、パネルを閉じる。入れ子の popover では親が開いたまま残り、
 *   親を閉じると子も閉じる。先に親を閉じてから開く (JS が無いときは CSS が親を隠す)
 */

export class InfoPopover {
  readonly #panel: HTMLElement;
  readonly #toggle: HTMLElement;

  constructor(panel: HTMLElement, toggle: HTMLElement) {
    this.#panel = panel;
    this.#toggle = toggle;
    toggle.setAttribute("aria-expanded", "false");
    panel.addEventListener("toggle", () => {
      toggle.setAttribute("aria-expanded", String(this.isOpen));
    });
    window.addEventListener("blur", () => this.close());

    for (const button of panel.querySelectorAll<HTMLButtonElement>(
      "button[popovertarget]"
    )) {
      const drawer = document.getElementById(
        button.getAttribute("popovertarget") ?? ""
      );
      if (drawer === null) continue;
      button.addEventListener("click", (event) => {
        event.preventDefault();
        this.openDrawer(drawer);
      });
    }
  }

  get isOpen(): boolean {
    return this.#panel.matches(":popover-open");
  }

  open(): void {
    if (!this.isOpen) this.#panel.showPopover();
  }

  close(): void {
    if (this.isOpen) this.#panel.hidePopover();
  }

  /**
   * パネルを閉じてドロワーを開く。フォーカスはドロワーの閉じるボタンへ移し、閉じたら帯の
   * 「情報」へ戻る (popover は開く直前にフォーカスがあった所へ返す)。
   */
  openDrawer(drawer: HTMLElement): void {
    this.close();
    if (drawer.matches(":popover-open")) return;
    this.#toggle.focus();
    drawer.showPopover();
    drawer.querySelector<HTMLElement>(".drawer-close")?.focus();
  }
}

/** エディタの URL に付けると、編集のドロワーを開く (作品ページの「情報」の「編集」)。 */
export const EDIT_INFO_HASH = "#info";

/** URL の `#` で開くドロワー。エディタの「履歴」「関連作品」が別の窓でここへ来る。 */
const HASH_DRAWERS: Readonly<Record<string, string>> = {
  "#history": "sketch-history",
  "#related": "sketch-related",
};

/**
 * `#history` / `#related` で来たら、該当のドロワーを開く。版が 1 つだけ・関連作品が無い作品
 * ではドロワーごと無いので、代わりに「情報」を開く (押したのに何も起きない、を避ける)。
 *
 * 開いたら `#` は外す。残すと、読み直すたび・版を行き来するたびに開いてしまう。
 */
export function openDrawerFromHash(info: InfoPopover): void {
  const id = HASH_DRAWERS[window.location.hash];
  if (id === undefined) return;
  const url = new URL(window.location.href);
  url.hash = "";
  window.history.replaceState(window.history.state, "", url.href);

  const drawer = document.getElementById(id);
  if (drawer === null) info.open();
  else info.openDrawer(drawer);
}
