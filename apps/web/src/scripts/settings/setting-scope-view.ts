/**
 * 設定を変える側の切り替えと、値を決めた所の印 (#1585 / ADR 1585)。設定のパネルと、右のパネルの「表示」が使う。
 */

import "../../styles/setting-scope.css";

import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import { SegmentedSwitch } from "../ui/segmented-switch";
import type { EditorSettings, SettingKey } from "./definitions";
import type { SettingOrigin, SettingScope } from "./setting-layers";

const t = editorMessages(pageLocale());

/** パネルに見せるもの。 */
export interface SettingsView {
  /** 選んでいる側の値。 */
  readonly values: EditorSettings;
  /** 選んでいる側。どちらかを選べないときは null。 */
  readonly scope: SettingScope | null;
  /** 値を決めた所。印を出さない環境では null。 */
  readonly origin: ((key: SettingKey) => SettingOrigin) | null;
}

export class ScopeSwitch {
  readonly element: HTMLElement;
  readonly #switch: SegmentedSwitch<SettingScope>;

  constructor(onSelect: (scope: SettingScope) => void) {
    this.element = document.createElement("div");
    this.element.className = "setting-scope";
    this.element.hidden = true;
    this.#switch = new SegmentedSwitch<SettingScope>(this.element, {
      label: t.settingScope,
      options: [
        { value: "all", text: t.allSketches, label: t.allSketches },
        { value: "sketch", text: t.thisSketch, label: t.thisSketch },
      ],
      value: "all",
      onSelect,
    });
  }

  show(scope: SettingScope | null): void {
    this.element.hidden = scope === null;
    if (scope !== null) this.#switch.value = scope;
  }
}

const NAMES: Record<SettingOrigin, string> = {
  default: t.initialValue,
  all: t.allSketches,
  sketch: t.thisSketch,
};

/** 決めた所の印。「このスケッチ」なら、押すと外せる。 */
export class OriginMark {
  readonly element = document.createElement("span");
  readonly #clear = document.createElement("button");

  constructor(name: string, onClear: () => void) {
    this.element.className = "setting-origin";
    this.element.hidden = true;
    this.#clear.type = "button";
    this.#clear.textContent = `${t.thisSketch} ×`;
    this.#clear.title = t.clearSketchSetting;
    this.#clear.setAttribute("aria-label", `${t.clearSketchSetting}: ${name}`);
    this.#clear.addEventListener("click", onClear);
  }

  show(origin: SettingOrigin | undefined): void {
    this.element.hidden = origin === undefined;
    if (origin === undefined || origin === this.element.dataset.origin) return;
    this.element.dataset.origin = origin;
    this.element.replaceChildren(
      origin === "sketch" ? this.#clear : NAMES[origin]
    );
  }
}
