/**
 * サイトの色のトークン (#410、ADR 0064 決定 2 → ADR 0067)。
 *
 * サイトは墨の暗い面に固定している (ADR 0067 決定 1)。色は `styles/tokens.css` に
 * 1 つの値で 1 か所だけ書く。見るのは、10 の色が揃っていること、明暗の切り替え
 * (`light-dark()`) に戻っていないこと、文字に使う色が地に対して 4.5:1 以上あること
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
  "live",
  "on-live",
  "danger",
] as const;
type ColorToken = (typeof COLOR_TOKENS)[number];

/** `--name: #rrggbb;` から色を取り出す。 */
function readColors(css: string): Map<ColorToken, string> {
  const colors = new Map<ColorToken, string>();
  for (const [, name, value] of css.matchAll(
    /--([a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi
  )) {
    if ((COLOR_TOKENS as readonly string[]).includes(name!)) {
      colors.set(name as ColorToken, value!);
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
const color = (token: ColorToken) => colors.get(token)!;

describe("色のトークン", () => {
  it("10 の色がすべて 1 つの値で定義されている", () => {
    expect([...colors.keys()].sort()).toEqual([...COLOR_TOKENS].sort());
  });

  it("明暗で切り替えない (light-dark() を使わず、color-scheme は dark だけ)", () => {
    const code = tokensCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toContain("light-dark(");
    expect(code).toMatch(/color-scheme:\s*dark;/);
  });

  it("相対輝度の計算が WCAG の基準値に合う (白と黒で 21:1)", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  it.each(["fg", "muted", "accent", "live", "danger"] as const)(
    "文字に使う --%s が地 (--bg) と面 (--surface) に対して 4.5:1 以上ある",
    (token) => {
      expect(contrast(color(token), color("bg"))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color(token), color("surface"))).toBeGreaterThanOrEqual(
        4.5
      );
    }
  );

  it.each([
    ["on-accent", "accent"],
    ["on-live", "live"],
  ] as const)(
    "塗りに載せる --%s が --%s に対して 4.5:1 以上ある",
    (on, fill) => {
      expect(contrast(color(on), color(fill))).toBeGreaterThanOrEqual(4.5);
    }
  );

  it("色の値は tokens.css だけに置き、BaseLayout に直書きしない", () => {
    // コメントの Issue 番号 (`#414` など) は色ではないので、コメントを除いて見る
    const code = baseLayout
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(baseLayout).toContain('import "../styles/tokens.css"');
  });
});
