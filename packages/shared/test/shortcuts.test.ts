import { describe, expect, it } from "vitest";

import { shortcutAction } from "../src/shortcuts";
import { SHORTCUT_CASES } from "./shortcut-cases";

describe("shortcutAction (#178)", () => {
  for (const { name, event, expected } of SHORTCUT_CASES) {
    it(name, () => {
      expect(shortcutAction(event)).toBe(expected);
    });
  }
});
