/**
 * サイトの色のトークン (#410、ADR 0064 決定 2)。
 *
 * 色は `styles/tokens.css` に `light-dark(明, 暗)` で 1 か所だけ書く。見るのは、
 * 8 つの色が明暗の両方で揃っていること、文字に使う色が地に対して 4.5:1 以上あること
 * (WCAG 2.x の AA)、色の値がほかの置き場 (BaseLayout) に戻っていないこと。
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const tokensCss = readFileSync(
  new URL("../src/styles/tokens.css", import.meta.url),
  "utf8"
);
const baseLayout = readFileSync(
  new URL("../src/layouts/BaseLayout.astro", import.meta.url),
  "utf8"
);

const COLOR_TOKENS = [
  "bg",
  "fg",
  "muted",
  "surface",
  "rule",
  "accent",
  "on-accent",
  "danger",
] as const;
type ColorToken = (typeof COLOR_TOKENS)[number];
type Scheme = "light" | "dark";

/** `--name: light-dark(#明, #暗);` から明暗の 2 値を取り出す。 */
function readColors(css: string): Map<ColorToken, Record<Scheme, string>> {
  const colors = new Map<ColorToken, Record<Scheme, string>>();
  const pattern =
    /--([a-z-]+):\s*light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)\s*;/gi;
  for (const [, name, light, dark] of css.matchAll(pattern)) {
    if ((COLOR_TOKENS as readonly string[]).includes(name!)) {
      colors.set(name as ColorToken, { light: light!, dark: dark! });
    }
  }
  return colors;
}

/** WCAG 2.x の相対輝度。 */
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const colors = readColors(tokensCss);
const color = (token: ColorToken, scheme: Scheme) => colors.get(token)![scheme];

describe("色のトークン", () => {
  it("8 つの色がすべて明暗の両方で定義されている", () => {
    expect([...colors.keys()].sort()).toEqual([...COLOR_TOKENS].sort());
  });

  it("相対輝度の計算が WCAG の基準値に合う (白と黒で 21:1)", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  describe.each(["light", "dark"] as const)("%s", (scheme) => {
    it.each(["fg", "muted", "accent", "danger"] as const)(
      "文字に使う --%s が地 (--bg) に対して 4.5:1 以上ある",
      (token) => {
        expect(
          contrast(color(token, scheme), color("bg", scheme))
        ).toBeGreaterThanOrEqual(4.5);
      }
    );

    it("ティールの塗りに載せる --on-accent が --accent に対して 4.5:1 以上ある", () => {
      expect(
        contrast(color("on-accent", scheme), color("accent", scheme))
      ).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("色の値は tokens.css だけに置き、BaseLayout に直書きしない", () => {
    // コメントの Issue 番号 (`#414` など) は色ではないので、コメントを除いて見る
    const code = baseLayout
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(baseLayout).toContain('import "../styles/tokens.css"');
  });
});
