import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { contrastRatio, readDesignTokens } from "../src/lib/ui/design-tokens";

const read = (name: string) =>
  readFileSync(new URL(`../src/styles/${name}`, import.meta.url), "utf8");
const tokens = readDesignTokens(read("tokens.css"));
const ground = read("editor-tools.css");

/** `color-mix(in srgb, var(--a) N%, …)` の N を、CSS の宣言から読む。 */
function ratio(name: string): number {
  const found = new RegExp(`--${name}: color-mix\\(in srgb, .*? (\\d+)%`).exec(
    ground
  );
  return Number(found?.[1]) / 100;
}

function mix(a: string, b: string, share: number): string {
  const channel = (hex: string, i: number) =>
    Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2]
    .map((i) =>
      Math.round(channel(a, i) * share + channel(b, i) * (1 - share))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`;
}

it.each(["dark", "light"] as const)(
  "%s の道具の文字は、真っ白・真っ黒の作品の上でも 4.5:1 を保つ",
  (scheme) => {
    const color = (name: string) => {
      const token = tokens.find((entry) => entry.name === name)!;
      return scheme === "light" ? (token.light ?? token.value) : token.value;
    };
    const texts = {
      fg: color("fg"),
      muted: mix(color("fg"), color("bg"), ratio("tool-muted")),
      danger: mix(color("danger"), color("fg"), ratio("tool-danger")),
    };
    for (const art of ["#ffffff", "#000000"]) {
      const behind = mix(color("bg"), art, ratio("tool-ground"));
      for (const [name, text] of Object.entries(texts))
        expect(
          contrastRatio(text, behind),
          `${name} / ${art}`
        ).toBeGreaterThanOrEqual(4.5);
    }
  }
);
