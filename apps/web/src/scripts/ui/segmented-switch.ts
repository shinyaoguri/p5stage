/**
 * アイコンを並べた択一の切り替え (#312)。
 *
 * 表示モードのように**いくつかの状態のうち今どれか**を 1 か所で示し、押した側へ移る
 * 部品。今は設定パネルの明暗 (#507) が使う。表示モードは ADR 0099 決定 4 で 2 つの
 * 押下ボタン (scripts/ui/view-toggle.ts) になり、枠と塗りの見た目だけをここから借りる。
 *
 * - ボタンは操作列と同じ `makeToolbarButton` で作る。**常に出す文字は増やさない**
 *   (#41 の 6) — 名前は `title` と `aria-label` が持つ
 * - 選ばれている側は `aria-pressed="true"` と `.is-active` (押下表示)。今いる側を
 *   押しても何も起きない (押すたびに反転しない)
 * - 状態の正本は使う側が持つ。この部品は選ばれた値を `onSelect` で知らせるだけで、
 *   表示は使う側が `value` を書いて揃える (ショートカットなど、部品の外から変わることがあるため)
 *
 * 見た目は styles/segmented-switch.css。
 */

import "../../styles/segmented-switch.css";

import { makeToolbarButton, type IconName } from "./toolbar-button";

export interface SegmentedSwitchOption<V extends string> {
  readonly value: V;
  readonly icon: IconName;
  /** 押すと何が起きるか。`title` と `aria-label` になる。 */
  readonly label: string;
  readonly id?: string;
}

export interface SegmentedSwitchOptions<V extends string> {
  /** 群の名前 (読み上げ用)。 */
  readonly label: string;
  readonly options: readonly SegmentedSwitchOption<V>[];
  readonly value: V;
  /** 今と違う側が押された。表示を変えるのは使う側 (`value` を書く)。 */
  readonly onSelect: (value: V) => void;
}

export class SegmentedSwitch<V extends string> {
  readonly element: HTMLElement;
  readonly #buttons: ReadonlyMap<V, HTMLButtonElement>;
  #value: V;

  constructor(host: HTMLElement, options: SegmentedSwitchOptions<V>) {
    this.#value = options.value;

    const group = document.createElement("div");
    group.className = "segmented-switch";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", options.label);

    const buttons = new Map<V, HTMLButtonElement>();
    for (const option of options.options) {
      const button = makeToolbarButton({
        id: option.id,
        icon: option.icon,
        label: option.label,
        onClick: () => {
          if (option.value === this.#value) return;
          options.onSelect(option.value);
        },
      });
      buttons.set(option.value, button);
      group.appendChild(button);
    }
    this.#buttons = buttons;

    this.element = group;
    host.appendChild(group);
    this.#render();
  }

  get value(): V {
    return this.#value;
  }

  /** 表示を揃える。`onSelect` は呼ばない。 */
  set value(value: V) {
    this.#value = value;
    this.#render();
  }

  #render(): void {
    for (const [value, button] of this.#buttons) {
      const selected = value === this.#value;
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("is-active", selected);
    }
  }
}
