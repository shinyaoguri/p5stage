/**
 * 表示モードの切り替え (#633 / ADR 0099 決定 4)。作品ページとエディタの帯で同じ部品。
 *
 * 2 つの `aria-pressed` のボタンを並べる。
 *
 * - **コード** (`#view-code`): コードを出す / 隠す。⌘/Ctrl + `\`
 * - **分ける** (`#view-split`): 押すと分ける、戻すと重ね。⌘/Ctrl + Shift + `\`。コードを
 *   隠している間は押せない (`aria-disabled`)。隠さずに置いておく — 出し入れすると、右に並ぶ
 *   全画面とメニューの位置がコードの出し入れのたびに動く (ADR 0110 決定 1)
 *
 * 狭い幅 (48rem 未満) では 2 つのボタンと全画面を「表示」のメニュー 1 つにまとめる
 * (ADR 0110 決定 5)。メニューもこの部品が作り、どちらを見せるかは CSS が幅で決める
 * (styles/view-toggle.css)。状態は 1 つなので、両方が同じ値を映す。
 *
 * 書くか見るかは画面が決めるので、ここには混ぜない (出したコードは作品ページでは読むだけ、
 * エディタでは書ける)。切り替えの形・名前・キーは両画面で同じ。
 *
 * - ボタンは操作列と同じ `makeToolbarButton` で作る。文字は広い幅で「コード」だけ添える
 * - 押している側は `aria-pressed="true"` と `.is-active`。見た目は択一の切り替えと同じ
 *   枠と塗り (styles/segmented-switch.css) を借りる — 帯の上では同じ「見え方」の群に読ませる
 * - 状態の正本は使う側が持つ。この部品は次の見え方を `onChange` で知らせるだけで、表示は
 *   使う側が `value` を書いて揃える (ショートカットなど、部品の外から変わることがあるため)
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import "../../styles/segmented-switch.css";
import "../../styles/view-toggle.css";

import {
  toggleCode,
  toggleSplit,
  type CodeView,
} from "../../lib/sketches/view-mode";
import { THIS_SCREEN, toggleFullscreen } from "./fullscreen-button";
import {
  DropdownMenu,
  makeMenuHeading,
  makeMenuItem,
  setMenuItemLabel,
} from "./menu";
import type { IconName } from "../../lib/ui/icons";
import { isMac, shortcutLabel } from "../../lib/ui/shortcut-list";
import { pageLocale } from "./page-locale";
import { makeToolbarButton } from "./toolbar-button";

const t = sketchMessages(pageLocale());

/** ショートカットの表記。 */
export function viewToggleShortcuts(): { code: string; split: string } {
  const mac = isMac();
  return {
    code: shortcutLabel("code", mac),
    split: shortcutLabel("split", mac),
  };
}

export interface ViewToggleOptions {
  readonly value: CodeView;
  /** ボタンが押された。表示を変えるのは使う側 (`value` を書く)。 */
  readonly onChange: (next: CodeView) => void;
  /**
   * 狭い幅のメニューに全画面を置くか (既定は置く)。モーダルの中では置かない — ページを全画面に
   * すると、先に開いているモーダルがその下に隠れる。
   */
  readonly fullscreen?: boolean;
}

export class ViewToggle {
  readonly element: HTMLElement;
  readonly #code: HTMLButtonElement;
  readonly #split: HTMLButtonElement;
  readonly #menuCode: HTMLButtonElement;
  readonly #menuSplit: HTMLButtonElement;
  #value: CodeView;

  constructor(host: HTMLElement, options: ViewToggleOptions) {
    this.#value = options.value;
    const keys = viewToggleShortcuts();
    const pickCode = () => options.onChange(toggleCode(this.#value));
    const pickSplit = () => {
      if (!this.#value.code) return;
      options.onChange(toggleSplit(this.#value));
    };

    const group = document.createElement("div");
    group.className = "segmented-switch view-toggle";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", t.viewMode);

    this.#code = makeToolbarButton({
      id: "view-code",
      icon: "code",
      label: t.showCodeKey(keys.code),
      text: t.code,
      onClick: pickCode,
    });
    this.#split = makeToolbarButton({
      id: "view-split",
      icon: "split",
      label: t.splitCodeKey(keys.split),
      onClick: pickSplit,
    });
    group.appendChild(this.#code);
    group.appendChild(this.#split);

    // 狭い幅の「表示」。並びの位置は 2 つのボタンと同じ (共有の右)。
    const menuHost = document.createElement("div");
    menuHost.className = "view-menu";
    const menuToggle = makeToolbarButton({
      id: "view-menu-toggle",
      icon: "view",
      label: t.view,
    });
    const menu = new DropdownMenu(menuHost, menuToggle, {
      id: "view-menu",
      label: t.view,
    });
    menu.body.appendChild(makeMenuHeading(t.view));
    this.#menuCode = viewMenuItem("view-menu-code", "code", t.showCode);
    this.#menuCode.addEventListener("click", pickCode);
    this.#menuSplit = viewMenuItem("view-menu-split", "split", t.splitCode);
    this.#menuSplit.addEventListener("click", (event) => {
      // 押せない間は閉じずに残す (押しても何も起きなかったことが分かるように)。
      if (!this.#value.code) {
        event.stopPropagation();
        return;
      }
      pickSplit();
    });
    menu.body.appendChild(this.#menuCode);
    menu.body.appendChild(this.#menuSplit);
    const fullscreen =
      options.fullscreen === false ? null : fullscreenMenuItem();
    if (fullscreen !== null) menu.body.appendChild(fullscreen);

    this.element = group;
    host.appendChild(group);
    host.appendChild(menuHost);
    this.#render();
  }

  get value(): CodeView {
    return this.#value;
  }

  /** 表示を揃える。`onChange` は呼ばない。 */
  set value(value: CodeView) {
    this.#value = value;
    this.#render();
  }

  #render(): void {
    const { code, split } = this.#value;
    this.#code.setAttribute("aria-pressed", String(code));
    this.#code.classList.toggle("is-active", code);
    this.#split.setAttribute("aria-pressed", String(split));
    this.#split.classList.toggle("is-active", code && split);
    // 分けるのはコードを出している間だけ。隠している間も並べ方は覚えていて、ボタンは
    // 位置を保ったまま押せない形で残す。
    this.#split.setAttribute("aria-disabled", String(!code));
    this.#menuCode.setAttribute("aria-pressed", String(code));
    this.#menuSplit.setAttribute("aria-pressed", String(code && split));
    this.#menuSplit.setAttribute("aria-disabled", String(!code));
  }
}

/** 「表示」の項目。今オンかは `aria-pressed` と「オン」の札が言う。 */
export function viewMenuItem(
  id: string,
  icon: IconName,
  label: string
): HTMLButtonElement {
  const item = makeMenuItem({ id, icon, label });
  item.classList.add("view-menu-item");
  const state = document.createElement("span");
  state.className = "view-menu-state";
  state.setAttribute("aria-hidden", "true");
  state.textContent = t.on;
  item.appendChild(state);
  return item;
}

/**
 * 「表示」の全画面の項目。帯の全画面ボタン (fullscreen-button.ts) と同じく、使えない環境
 * では作らない。名前は今の状態で入れ替わり、入る側は帯と同じ「この画面に映す」(ADR 1266)。
 */
function fullscreenMenuItem(): HTMLButtonElement | null {
  if (!document.fullscreenEnabled) return null;
  const item = makeMenuItem({
    id: "view-menu-fullscreen",
    icon: "fullscreen",
    label: THIS_SCREEN,
    onClick: () => void toggleFullscreen(),
  });
  const render = (): void => {
    const on = document.fullscreenElement !== null;
    setMenuItemLabel(item, on ? t.exitFullscreen : THIS_SCREEN);
  };
  document.addEventListener("fullscreenchange", render);
  render();
  return item;
}
