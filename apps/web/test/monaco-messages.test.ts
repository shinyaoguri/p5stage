import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MONACO_MESSAGES } from "../src/scripts/editor/monaco-messages";

/** Monaco の版で変わる文言の番号が、いまの版と合っているか (#1295)。 */
describe("MONACO_MESSAGES", () => {
  // package.json は exports に無いので、公開された入口 (`esm/vs/…`) から辿る。
  const entry = createRequire(import.meta.url).resolve("monaco-editor/editor");
  const root = entry.slice(0, entry.lastIndexOf("/vs/") + "/vs".length);
  const source = [
    "editor/contrib/find/browser/findWidget.js",
    "base/browser/ui/findinput/findInputToggles.js",
    "base/browser/ui/findinput/replaceInput.js",
  ]
    .map((file) => readFileSync(join(root, file), "utf8"))
    .join("\n");

  for (const [index, { en }] of Object.entries(MONACO_MESSAGES)) {
    it(`${index} は「${en}」`, () => {
      expect(source).toContain(`localize(${index}, "${en}"`);
    });
  }
});
