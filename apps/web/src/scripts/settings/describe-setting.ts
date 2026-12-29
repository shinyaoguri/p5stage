/** 設定の値を、人が読める言葉にする (#1585)。 */

import { editorMessages } from "../../lib/i18n/editor";
import type { Locale } from "../../lib/i18n/locale";
import {
  SETTING_DEFS,
  SETTING_GROUPS,
  type EditorSettings,
  type SettingDef,
  type SettingKey,
} from "./definitions";

/** 項目の名前。パネルでは群の見出しの下に置く名前なので、ここだけで分かるよう見出しも付ける。 */
export function settingName(key: SettingKey, locale: Locale): string {
  const group = SETTING_GROUPS.find(({ keys }) => keys.includes(key))?.title;
  const label = SETTING_DEFS[key].label[locale];
  return group === undefined ? label : `${group[locale]} › ${label}`;
}

function describeValue(def: SettingDef, value: unknown, locale: Locale) {
  if (def.kind === "boolean")
    return editorMessages(locale)[value === true ? "settingOn" : "settingOff"];
  if (def.kind === "enum")
    return (
      def.options.find((option) => option.value === value)?.label[locale] ??
      String(value)
    );
  return `${String(value)}${def.kind === "number" ? (def.unit ?? "") : ""}`;
}

/** 「文字の大きさ: 16px → 24px」の形。 */
export function describeChange(
  key: SettingKey,
  from: EditorSettings,
  to: EditorSettings,
  locale: Locale
): string {
  const def: SettingDef = SETTING_DEFS[key];
  const [before, after] = [from, to].map((settings) =>
    describeValue(def, settings[key], locale)
  );
  return `${settingName(key, locale)}: ${before} → ${after}`;
}
