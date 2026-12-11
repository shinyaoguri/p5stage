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
 * **枠と十字は SVG で描き、「十字 → 線 → 中身」で現れる** (ADR 0064 追記、#416)。
 * パネルは外側 (`.menu-panel`: 開閉・名前・枠) と内側 (`.menu-body`: 項目の並び) の
 * 2 枚で、持ち主が項目を入れるのは内側 (`body`)。
 * 開く動きは項目数によらず 200ms (`MENU_DURATION`、#499) で、閉じるときも同じ動きを 200ms で
 * 逆に再生する。
 */

import "../../styles/menu.css";

import { MENU_DURATION } from "../../lib/ui/appear-schedule";
import { Appearance, visibleElements } from "./appear";
import { drawFrame } from "./frame";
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
 */
export class DropdownMenu {
  readonly #host: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #panel: HTMLElement;
  readonly #body: HTMLElement;
  readonly #appearance: Appearance;
  readonly #labelFor: ((open: boolean) => string) | null;
  #open = false;

  constructor(
    host: HTMLElement,
    toggle: HTMLButtonElement,
    options: DropdownMenuOptions
  ) {
    this.#host = host;
    this.#toggle = toggle;
    this.#labelFor = options.labelFor ?? null;

    this.#panel = document.createElement("div");
    this.#panel.className = "menu-panel";
    this.#panel.id = options.id;
    this.#panel.setAttribute("role", "group");
    this.#panel.setAttribute("aria-label", options.label);
    this.#panel.hidden = true;

    this.#body = document.createElement("div");
    this.#body.className = "menu-body";
    this.#panel.appendChild(this.#body);

    const frame = drawFrame(this.#panel, { bordered: true });
    const body = this.#body;
    this.#appearance = new Appearance({
      frame: frame.parts,
      // 群 (`menu-group`) は箱を作らないので、項目を直に数える。
      items: () =>
        visibleElements(
          body.querySelectorAll(
            ".menu-item, .menu-heading, .menu-note, .menu-separator, .segmented-switch"
          )
        ),
      // 項目数によらず 200ms で出揃う (#499)。等倍では項目が多いと出揃うまで待たされる。
      duration: MENU_DURATION,
      // 閉じるときも同じ 200ms で逆に再生する (#499)。
      animateClose: true,
    });

    toggle.setAttribute("aria-controls", this.#panel.id);
    toggle.addEventListener("click", () => this.toggle());

    this.#host.classList.add("menu-host");
    this.#host.appendChild(toggle);
    this.#host.appendChild(this.#panel);

    this.#bindDismissals();
    this.#apply();
  }

  /** 項目を入れるパネル。中身の差し替えは持ち主の役目。 */
  get body(): HTMLElement {
    return this.#body;
  }

  get isOpen(): boolean {
    return this.#open;
  }

  toggle(): void {
    this.#open = !this.#open;
    this.#apply();
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    this.#apply();
  }

  /** 閉じて開閉ボタンへ戻る。項目を押した後の後始末。 */
  closeAndFocus(): void {
    const wasOpen = this.#open;
    this.close();
    if (wasOpen) this.#toggle.focus();
  }

  /**
   * 閉じ方は開閉ボタンの押し直し以外に 3 つ。
   *
   * ドロップダウンは「外を触れば消える」パネルとして期待されるし、キーボードだけで
   * 使う人には**触る外側が無い**ので Escape とフォーカス外れの両方が要る。
   * 張るのは**器に対して 1 度だけ**。中身を作り直しても積み上がらない。
   */
  #bindDismissals(): void {
    document.addEventListener("pointerdown", (event) => {
      if (!this.#open) return;
      const target = event.target;
      if (target instanceof Node && this.#host.contains(target)) return;
      this.close();
    });

    // 項目を押したら閉じる。開いた先 (ダイアログ・ドロワー) にメニューが重なった
    // まま残らないようにする。委譲で受けるので、後から足された項目にも効く。
    this.#panel.addEventListener("click", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".menu-item") !== null) {
        this.close();
      }
    });

    this.#host.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.#open) return;
      // パネルの中の Escape はここで止める (下のダイアログや Monaco へ渡さない)。
      event.stopPropagation();
      this.closeAndFocus();
    });

    // Tab で外へ出たら閉じる (開いたまま置き去りにしない)。
    this.#host.addEventListener("focusout", (event) => {
      if (!this.#open) return;
      const next = event.relatedTarget;
      if (next instanceof Node && this.#host.contains(next)) return;
      this.close();
    });
  }

  /**
   * 開閉の状態を DOM へ映す。
   *
   * 開閉の状態 (`aria-expanded`・押されたままの見た目) はすぐ切り替える。パネルを隠すのは
   * `Appearance` が決める — 開く動きを 200ms で逆に再生し切ってから (開く途中ならそこから)。
   */
  #apply(): void {
    if (this.#open) {
      this.#panel.hidden = false;
      this.#appearance.open();
    } else if (!this.#panel.hidden) {
      this.#appearance.close(() => {
        this.#panel.hidden = true;
      });
    }
    this.#toggle.setAttribute("aria-expanded", String(this.#open));
    // 開いている間は押されたままに見せる (アイコンなので文字で示せない)。
    this.#toggle.classList.toggle("is-active", this.#open);
    this.renderLabel();
  }

  /** 開閉ボタンの名前を今の開閉から付け直す。名前に状態を含む持ち主が、状態の変化で呼ぶ。 */
  renderLabel(): void {
    if (this.#labelFor === null) return;
    const label = this.#labelFor(this.#open);
    this.#toggle.title = label;
    this.#toggle.setAttribute("aria-label", label);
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
 * 閉じているかは**開閉ボタンの `aria-expanded`** で見る (即時に切り替わる)。項目が
 * 見えているかでは判定できない — メニューは閉じるときに 200ms かけて逆に再生してから
 * 隠れる (#499) ので、その間に項目へ返したフォーカスは、パネルが隠れた時点で外れる (#510)。
 */
export function focusMenuOpener(item: HTMLElement): void {
  const toggle = item
    // 右端のメニュー (components/BarMenu.astro — ADR 0099 決定 5) は HTML に描く popover で、
    // 器の形 (開閉ボタンが直下に居る) だけが同じ。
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
  const glyph = document.createElement("span");
  glyph.className = "menu-item-icon";
  glyph.innerHTML = ICONS[icon];
  glyph.querySelector("svg")?.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.className = "menu-item-label";
  text.textContent = label;

  element.replaceChildren(glyph, text);
}
