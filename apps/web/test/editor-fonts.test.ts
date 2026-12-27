import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

import { DEFAULT_FONT_FAMILY } from "../src/scripts/settings/definitions";
import {
  EDITOR_FONTS,
  editorFontOf,
  familyOf,
} from "../src/scripts/settings/fonts";
import { sanitizeSettings } from "../src/scripts/settings/settings";

const require = createRequire(import.meta.url);
const source = readFileSync(
  new URL("../src/scripts/settings/font-loader.ts", import.meta.url),
  "utf8"
);

describe("エディタの書体の一覧 (#1377)", () => {
  it("一覧の名前と、読み込む CSS の @font-face の名前が同じ", () => {
    // 違っていると、読み込んでも当たらず、黙って既定の書体で出る。
    for (const { name, face } of EDITOR_FONTS) {
      const listed = new RegExp(`"?${name}"?: \\[([^\\]]+)\\]`).exec(source);
      const files = (listed?.[1] ?? "")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(
          (id) => new RegExp(`import ${id} from "([^"?]+)`).exec(source)?.[1]
        );
      expect(files.length, name).toBeGreaterThan(0);
      for (const file of files) {
        expect(readFileSync(require.resolve(file!), "utf8")).toContain(
          `font-family: '${face}';`
        );
      }
    }
  });

  it("選んだ値は検証を通り、同じ書体として読み戻せる", () => {
    for (const font of EDITOR_FONTS) {
      const { fontFamily } = sanitizeSettings({ fontFamily: familyOf(font) });
      expect(editorFontOf(fontFamily)).toBe(font);
    }
    expect(editorFontOf(DEFAULT_FONT_FAMILY)).toBeUndefined();
    expect(editorFontOf("Menlo")).toBeUndefined();
  });
});
