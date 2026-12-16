import { describe, expect, it } from "vitest";

import { ICONS } from "../src/lib/ui/icons";
import { PAGE_ICONS } from "../src/lib/ui/page-icons";

describe("共通のアイコン", () => {
  it("Astro から直接埋めても、操作の名前を絵が重ねて読み上げない", () => {
    for (const [name, svg] of [
      ...Object.entries(ICONS),
      ...Object.entries(PAGE_ICONS),
    ]) {
      expect(svg, name).toMatch(/^<svg\s[^>]*aria-hidden="true"[^>]*>/);
      expect(svg, name).toContain("currentColor");
      expect(svg, name).toMatch(/<\/svg>$/);
    }
  });

  it("線画と、小さくても塗りで区別する実行・停止や GitHub のマークを両立する", () => {
    expect(ICONS.settings).toContain('stroke="currentColor"');
    for (const svg of [ICONS.play, ICONS.stop, ICONS.github]) {
      expect(svg).toContain('fill="currentColor"');
    }
    expect(ICONS.play).not.toBe(ICONS.stop);
    expect(ICONS.schemeSystem).toContain('fill="currentColor"');
  });
});
