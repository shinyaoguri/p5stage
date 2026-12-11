/**
 * サイトの色のトークン (#410、ADR 0064 決定 2 → ADR 0067 → ADR 0070)。
 *
 * 色は `styles/tokens.css` にだけ書く。暗 (墨) は `:root`、明は `:root[data-scheme="light"]` と
 * 端末が明るいときのメディアクエリの 2 か所に同じ値で宣言し直す (ADR 0070)。見るのは、
 * どちらの系統にも同じ色の名前が揃っていること、明の 2 か所が揃っていること、
 * `light-dark()` に戻っていないこと、文字に使う色が地と面に対して 4.5:1 以上あること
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
  "ok",
  "info",
  "warn",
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

/** 中括弧の対応をたどって、`selector {` から始まる宣言の塊を取り出す。 */
function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return "";
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  return "";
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

const code = tokensCss.replace(/\/\*[\s\S]*?\*\//g, "");
const darkBlock = block(code, ":root");
const lightBlock = block(code, ':root[data-scheme="light"]');
const mediaBlock = block(
  block(code, "@media (prefers-color-scheme: light)"),
  ':root:not([data-scheme="dark"])'
);
const SCHEMES = {
  dark: readColors(darkBlock),
  light: readColors(lightBlock),
} as const;

describe("色のトークン", () => {
  it.each(Object.keys(SCHEMES) as (keyof typeof SCHEMES)[])(
    "%s の系統に 13 の色がすべて 1 つの値で定義されている",
    (scheme) => {
      expect([...SCHEMES[scheme].keys()].sort()).toEqual(
        [...COLOR_TOKENS].sort()
      );
    }
  );

  it("端末が明るいときの明の値が、明を選んだときと同じ", () => {
    expect(mediaBlock).not.toBe("");
    expect(Object.fromEntries(readColors(mediaBlock))).toEqual(
      Object.fromEntries(SCHEMES.light)
    );
  });

  it("暗を選んだ人には端末が明るくても明の値を当てない", () => {
    expect(code).toMatch(
      /@media \(prefers-color-scheme: light\)\s*\{\s*:root:not\(\[data-scheme="dark"\]\)/
    );
  });

  it("light-dark() を使わず、color-scheme を系統ごとに宣言する", () => {
    expect(code).not.toContain("light-dark(");
    expect(darkBlock).toMatch(/color-scheme:\s*dark;/);
    expect(lightBlock).toMatch(/color-scheme:\s*light;/);
    expect(mediaBlock).toMatch(/color-scheme:\s*light;/);
  });

  it("明暗で変わらない墨と紙は :root にだけ置く", () => {
    expect(darkBlock).toMatch(/--ink:\s*#0b0b0c;/);
    expect(darkBlock).toMatch(/--paper:\s*#f6f6f1;/);
    expect(lightBlock).not.toMatch(/--(ink|paper):/);
  });

  it("明の地は紙、暗の地は墨と同じ値 (エディタの文字の影のコントラストはこの値で測る)", () => {
    expect(SCHEMES.light.get("bg")).toBe(
      darkBlock.match(/--paper:\s*(#[0-9a-f]{6})/i)?.[1]
    );
    expect(SCHEMES.dark.get("bg")).toBe(
      darkBlock.match(/--ink:\s*(#[0-9a-f]{6})/i)?.[1]
    );
  });

  it("コードの影の縁は明のときだけ地の色で入り、暗では何も描かない (#598)", () => {
    const edge = (css: string) =>
      css.match(/--code-shadow-edge:\s*([^;]+);/)?.[1]?.replace(/\s+/g, " ");
    expect(edge(darkBlock)).toBe("0 0 0 transparent");
    expect(edge(lightBlock)).toBe(
      "0 0 1px var(--bg), 0 0 1px var(--bg), 0 0 1px var(--bg)"
    );
    // 端末の明暗で明になるときも同じ値 (片方だけ直す取りこぼしを止める)。
    expect(edge(mediaBlock)).toBe(edge(lightBlock));
  });

  it("相対輝度の計算が WCAG の基準値に合う (白と黒で 21:1)", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
  });

  describe.each(Object.keys(SCHEMES) as (keyof typeof SCHEMES)[])(
    "%s の系統",
    (scheme) => {
      const color = (token: ColorToken) => SCHEMES[scheme].get(token)!;

      it.each([
        "fg",
        "muted",
        "accent",
        "live",
        "danger",
        "ok",
        "info",
        "warn",
      ] as const)(
        "文字に使う --%s が地 (--bg) と面 (--surface) に対して 4.5:1 以上ある",
        (token) => {
          expect(contrast(color(token), color("bg"))).toBeGreaterThanOrEqual(
            4.5
          );
          expect(
            contrast(color(token), color("surface"))
          ).toBeGreaterThanOrEqual(4.5);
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
