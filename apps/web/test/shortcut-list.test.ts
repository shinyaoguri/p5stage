import { shortcutAction } from "@p5stage/shared";
import { expect, it } from "vitest";
import {
  SHORTCUT_IDS,
  chordFor,
  shortcutBindings,
  shortcutLabel,
} from "../src/lib/ui/shortcut-list";

it.each([true, false])(
  "画面全体で受けるキーは、一覧の表記どおりに判定される (mac: %s)",
  (mac) => {
    for (const id of SHORTCUT_IDS) {
      for (const binding of shortcutBindings(id)) {
        const { mod, shift, alt, key } = chordFor(binding, mac);
        const pressed = shortcutAction({
          key: shift ? key : key.length === 1 ? key.toLowerCase() : key,
          code: "",
          ctrlKey: mod === true && !mac,
          metaKey: mod === true && mac,
          shiftKey: shift === true,
          altKey: alt === true,
          isComposing: false,
          keyCode: 0,
        });
        // コードの欄のキーは、画面全体のキーに取られない。
        expect(pressed, id).toBe(binding.action ?? null);
      }
    }
  }
);

it("どちらの端末でも、同じキーを 2 つの操作に割り当てない", () => {
  for (const mac of [true, false]) {
    const labels = SHORTCUT_IDS.flatMap((id) =>
      shortcutLabel(id, mac).split(" / ")
    );
    expect(new Set(labels).size).toBe(labels.length);
  }
});

it("表記は端末に合わせる", () => {
  expect(shortcutLabel("format", true)).toBe("⌥⇧F");
  expect(shortcutLabel("format", false)).toBe("Shift+Alt+F");
  expect(shortcutLabel("moveLine", false)).toBe("Alt+↑ / Alt+↓");
  expect(shortcutLabel("replace", true)).toBe("⌥⌘F");
});
