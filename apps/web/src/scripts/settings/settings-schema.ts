/** `editor.json` の補完・説明・書き間違いの知らせ (#1585)。中身は項目の表 (definitions.ts) から作る。 */

import { EDITOR_SETTINGS_FILE } from "../../lib/sketches/editor-files";
import type { Locale } from "../../lib/i18n/locale";
import { SETTING_DEFS, type SettingDef, type SettingKey } from "./definitions";
import { settingName } from "./describe-setting";
import { SYNCED_KEYS } from "./settings";

function valueSchema(def: SettingDef, locale: Locale) {
  switch (def.kind) {
    case "number":
      return { type: "number", minimum: def.min, maximum: def.max };
    case "boolean":
      return { type: "boolean" };
    case "enum":
      return {
        enum: def.options.map(({ value }) => value),
        enumDescriptions: def.options.map(({ label }) => label[locale]),
      };
    case "color":
      return { type: "string", format: "color-hex" };
    case "text":
      return { type: "string" };
  }
}

export function settingsFileSchema(locale: Locale) {
  const property = (key: SettingKey) => {
    const def: SettingDef = SETTING_DEFS[key];
    return {
      description: settingName(key, locale),
      default: def.default,
      ...valueSchema(def, locale),
    };
  };
  return {
    uri: "p5stage://editor-settings.json",
    fileMatch: [EDITOR_SETTINGS_FILE],
    schema: {
      type: "object",
      allowComments: true,
      allowTrailingCommas: true,
      additionalProperties: false,
      properties: Object.fromEntries(
        SYNCED_KEYS.map((key) => [key, property(key)])
      ),
    },
  };
}
