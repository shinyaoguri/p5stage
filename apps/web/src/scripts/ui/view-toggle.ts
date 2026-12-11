/**
 * 表示モードの切り替え (#633 / ADR 0099 決定 4)。作品ページとエディタの帯で同じ部品。
 *
 * 2 つの `aria-pressed` のボタンを並べる。
 *
 * - **コード** (`#view-code`): コードを出す / 隠す。⌘/Ctrl + `\`
 * - **分ける** (`#view-split`): コードを出している間だけ隣に出る。押すと分ける、戻すと
 *   重ね。⌘/Ctrl + Shift + `\`
 *
 * 書くか見るかは画面が決めるので、ここには混ぜない (出したコードは作品ページでは読むだけ、
 * エディタでは書ける)。切り替えの形・名前・キーは両画面で同じ。
 *
 * - ボタンは操作列と同じ `makeToolbarButton` で作る。常に出す文字は増やさない (#41 の 6)
 * - 押している側は `aria-pressed="true"` と `.is-active`。見た目は択一の切り替えと同じ
 *   枠と塗り (styles/segmented-switch.css) を借りる — 帯の上では同じ「見え方」の群に読ませる
 * - 状態の正本は使う側が持つ。この部品は次の見え方を `onChange` で知らせるだけで、表示は
 *   使う側が `value` を書いて揃える (ショートカットなど、部品の外から変わることがあるため)
 */

import "../../styles/segmented-switch.css";

import {
  toggleCode,
  toggleSplit,
  type CodeView,
} from "../../lib/sketches/view-mode";
import { makeToolbarButton } from "./toolbar-button";

/** ショートカットの表記。mac は ⌘、それ以外は Ctrl。 */
export function viewToggleShortcuts(): { code: string; split: string } {
  const mac = navigator.userAgent.includes("Macintosh");
  return mac
    ? { code: "⌘\\", split: "⌘⇧\\" }
    : { code: "Ctrl+\\", split: "Ctrl+Shift+\\" };
}

export interface ViewToggleOptions {
  readonly value: CodeView;
  /** ボタンが押された。表示を変えるのは使う側 (`value` を書く)。 */
  readonly onChange: (next: CodeView) => void;
}

export class ViewToggle {
  readonly element: HTMLElement;
  readonly #code: HTMLButtonElement;
  readonly #split: HTMLButtonElement;
  #value: CodeView;

  constructor(host: HTMLElement, options: ViewToggleOptions) {
    this.#value = options.value;
    const keys = viewToggleShortcuts();

    const group = document.createElement("div");
    group.className = "segmented-switch view-toggle";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "表示モード");

    this.#code = makeToolbarButton({
      id: "view-code",
      icon: "code",
      label: `コードを表示 (${keys.code})`,
      onClick: () => options.onChange(toggleCode(this.#value)),
    });
    this.#split = makeToolbarButton({
      id: "view-split",
      icon: "split",
      label: `コードと作品を分けて並べる (${keys.split})`,
      onClick: () => options.onChange(toggleSplit(this.#value)),
    });
    group.appendChild(this.#code);
    group.appendChild(this.#split);

    this.element = group;
    host.appendChild(group);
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
    this.#split.classList.toggle("is-active", split);
    // 分けるのはコードを出している間だけ。隠している間も並べ方は覚えている。
    this.#split.hidden = !code;
  }
}
