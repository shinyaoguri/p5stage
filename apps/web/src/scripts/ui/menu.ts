/**
 * 開閉するだけのドロップダウン (#87 の段階 2)。
 *
 * 操作列に 12 個のアイコンが並んでいた状態から、押す頻度の低いものをここへ移す。
 * メニューが 2 つ (アカウント・作品) になるので、開閉の作法を 1 か所で持つ。
 *
 * **矢印キーで辿る `menu` ではなく、開閉するだけのパネルとして作る** (アカウント
 * メニューが先に選んだ形をそのまま部品にした)。項目は Tab で辿れる普通のボタンで、
 * `role="menu"` を名乗って矢印キーの期待だけ生む、ということをしない。
 *
 * **中はアイコンだけにしない。** 操作列ではアイコンだけで足りていたものも、縦に
 * 並ぶと見分けが付かない。項目はアイコンと文字を両方持つ (`makeMenuItem`)。
 *
 * **開閉はブラウザの `popover`、枠と動きと閉じ方の残りは `bindMenuPopover`** (ADR 0154)。
 * 帯の右端のメニュー (`BarMenu.astro`) と同じ部品に乗る。パネルは外側 (`.menu-panel`:
 * 開閉・名前・枠) と内側 (`.menu-body`: 項目の並び) の 2 枚で、持ち主が項目を入れるのは
 * 内側 (`body`)。
 */

import "../../styles/menu.css";

import { bindMenuPopover, type MenuPopover } from "./popover-menu";
import { ICONS, type IconName } from "./toolbar-button";

export interface DropdownMenuOptions {
  /** メニュー本体の id (`aria-controls` の行き先)。 */
  readonly id: string;
  /** メニューの名前。中身が何の集まりかを支援技術へ渡す。 */
  readonly label: string;
  /**
   * 開閉に合わせた**開閉ボタンの名前**。
   *
   * アイコンは文字を持たないので、開いているかどうかは名前が言うしかない
   * (`aria-expanded` は状態を伝えるが、押すと何が起きるかは伝えない)。
   */
  labelFor?(open: boolean): string;
}

/**
 * 開閉ボタンと、その下に開くパネル。
 *
 * 器 (`host`) には開閉ボタンとパネルだけが入る。**パネルはボタンの直後**に置く —
 * Tab で開いた次に中身へ入れる並びになる。
 *
 * パネルは top layer に出る (`popover`) ので、器を基準に置けない。開閉ボタンの位置は
 * `bindMenuPopover` (`anchored`) が CSS の変数で渡し、置き方そのもの (右端をそろえる・狭い
 * 幅で画面いっぱい) は CSS が決める。
 */
export class DropdownMenu {
  readonly #toggle: HTMLButtonElement;
  readonly #panel: HTMLElement;
  readonly #body: HTMLElement;
  readonly #popover: MenuPopover;

  constructor(
    host: HTMLElement,
    toggle: HTMLButtonElement,
    options: DropdownMenuOptions
  ) {
    this.#toggle = toggle;

    this.#panel = document.createElement("div");
    this.#panel.className = "menu-panel";
    this.#panel.id = options.id;
    this.#panel.popover = "auto";
    this.#panel.setAttribute("role", "group");
    this.#panel.setAttribute("aria-label", options.label);

    this.#body = document.createElement("div");
    this.#body.className = "menu-body";
    this.#panel.appendChild(this.#body);

    toggle.setAttribute("aria-controls", this.#panel.id);
    toggle.popoverTargetElement = this.#panel;

    host.classList.add("menu-host");
    host.appendChild(toggle);
    host.appendChild(this.#panel);

    this.#popover = bindMenuPopover(host, this.#panel, toggle, {
      anchored: true,
      ...(options.labelFor === undefined ? {} : { labelFor: options.labelFor }),
    });
  }

  /** 外側の箱 (`popover`)。大きさを変える持ち主と、開閉を受ける持ち主が使う。 */
  get panel(): HTMLElement {
    return this.#panel;
  }

  /** 項目を入れるパネル。中身の差し替えは持ち主の役目。 */
  get body(): HTMLElement {
    return this.#body;
  }

  get isOpen(): boolean {
    return this.#popover.isOpen;
  }

  toggle(): void {
    this.#panel.togglePopover();
  }

  close(): void {
    if (this.isOpen) this.#panel.hidePopover();
  }

  /** 閉じて開閉ボタンへ戻る。項目を押した後の後始末。 */
  closeAndFocus(): void {
    const wasOpen = this.isOpen;
    this.close();
    if (wasOpen) this.#toggle.focus();
  }

  /** 開閉ボタンの名前を今の開閉から付け直す。名前に状態を含む持ち主が、状態の変化で呼ぶ。 */
  renderLabel(): void {
    this.#popover.renderLabel();
  }
}

export interface MenuItemOptions {
  readonly label: string;
  readonly icon: IconName;
  readonly id?: string;
  readonly onClick?: () => void;
}

/** メニューの項目 (押すと何かが起きるもの)。 */
export function makeMenuItem(options: MenuItemOptions): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "menu-item";
  if (options.id !== undefined) button.id = options.id;
  fillMenuItem(button, options.icon, options.label);
  if (options.onClick !== undefined) {
    button.addEventListener("click", options.onClick);
  }
  return button;
}

export interface MenuLinkOptions {
  readonly label: string;
  readonly icon: IconName;
  readonly id?: string;
}

/**
 * メニューの項目のうち、行き先があるもの。
 *
 * **リンクはリンクのまま**にする — 別のタブで開く・URL をコピーするといった、
 * リンクにしかできない操作が要る (操作列の `makeToolbarLink` と同じ理由)。
 */
export function makeMenuLink(options: MenuLinkOptions): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = "menu-item";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (options.id !== undefined) link.id = options.id;
  fillMenuItem(link, options.icon, options.label);
  return link;
}

/**
 * 項目の名前を差し替える。
 *
 * 開いているパネルを閉じる項目 (ドロワーの開閉) は、押すと何が起きるかが状態で
 * 変わる。**文字が名前を持つ**ので、`title` / `aria-label` ではなくこちらを直す。
 */
export function setMenuItemLabel(item: HTMLElement, label: string): void {
  const text = item.querySelector(".menu-item-label");
  if (text !== null) text.textContent = label;
}

/**
 * 項目から開いたパネルを閉じた後、フォーカスを戻す。
 *
 * 戻し先は**その項目**…だが、メニューが閉じていれば項目はやがて隠れ、フォーカスが
 * body へ落ちて行き場を失う。そのときは代わりに**メニューの開閉ボタン**へ戻す。
 * 押せる場所のうち、いちばん項目に近い。
 *
 * 閉じているかは**開閉ボタンの `aria-expanded`** で見る (`beforetoggle` で即時に切り替わる)。
 * 項目が見えているかでは判定できない — メニューは閉じるときに 200ms かけて薄くなってから
 * 隠れる (ADR 0154) ので、その間に項目へ返したフォーカスは、パネルが隠れた時点で外れる (#510)。
 */
export function focusMenuOpener(item: HTMLElement): void {
  const toggle = item
    // 右端のメニュー (components/BarMenu.astro — ADR 0099 決定 5) は HTML に描く popover で、
    // 器の形 (開閉ボタンが直下に居る) も同じ。
    .closest(".menu-host, .bar-menu-host")
    ?.querySelector<HTMLElement>(":scope > button");
  const menuClosed =
    toggle !== null &&
    toggle !== undefined &&
    toggle.getAttribute("aria-expanded") !== "true";
  if (!menuClosed && item.offsetParent !== null) {
    item.focus();
    return;
  }
  toggle?.focus();
}

/**
 * パネルの見出し。開閉ボタンがアイコンだけなので、何を開いたかを文字で言う。
 *
 * 読み上げにはパネルの名前 (`aria-label`) が同じことを伝えるので、二重に読ませない。
 */
export function makeMenuHeading(text: string): HTMLElement {
  const heading = document.createElement("p");
  heading.className = "menu-heading";
  heading.setAttribute("aria-hidden", "true");
  heading.textContent = text;
  return heading;
}

/** 項目の区切り。意味の違う群の間にだけ入れる。 */
export function makeMenuSeparator(): HTMLElement {
  const separator = document.createElement("div");
  separator.className = "menu-separator";
  // 見た目の区切りでしかないので読み上げには渡さない。
  separator.setAttribute("aria-hidden", "true");
  return separator;
}

/**
 * 項目の中身 (アイコン + 文字)。
 *
 * アイコンは読み上げから外す。名前は文字の方が持つので、両方読ませると二重になる
 * (操作列のアイコンボタンが `aria-label` を持つのとは事情が逆)。
 */
function fillMenuItem(
  element: HTMLElement,
  icon: IconName,
  label: string
): void {
  // HTML に描く項目 (components/MenuItemBody.astro) と同じ形にする。見本帳の e2e が比べる。
  const glyph = document.createElement("span");
  glyph.className = "menu-item-icon";
  glyph.setAttribute("aria-hidden", "true");
  glyph.innerHTML = ICONS[icon];

  const text = document.createElement("span");
  text.className = "menu-item-label";
  text.textContent = label;

  element.replaceChildren(glyph, text);
}
