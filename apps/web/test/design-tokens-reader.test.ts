/**
 * 見本帳 (`/design` — #571) が tokens.css からトークンを読む部分。見本帳は値を写さず、
 * ここで拾った宣言を並べるので、拾い漏れがそのまま見本帳の欠けになる。
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  contrastRatio,
  cssBlock,
  readDesignTokens,
  tokenGroup,
} from "../src/lib/ui/design-tokens";

const tokensCss = readFileSync(
  new URL("../src/styles/tokens.css", import.meta.url),
  "utf8"
);

describe("readDesignTokens", () => {
  it("暗の値・明の値・同じ行の説明を拾い、書いた順に並べる", () => {
    const css = `
:root {
  color-scheme: dark;
  --bg: #0b0b0c; /* 地 (墨) */
  --fg: #f2f2ee;
  /* 行の前のコメントは説明にしない */
  --unit: 8px;
  --ease-out: cubic-bezier(0.2, 0, 0, 1);
}
:root[data-scheme="light"] {
  --bg: #f6f6f1;
  --fg: #0b0b0c;
}
`;
    expect(readDesignTokens(css)).toEqual([
      {
        name: "bg",
        value: "#0b0b0c",
        light: "#f6f6f1",
        note: "地 (墨)",
        group: "color",
      },
      {
        name: "fg",
        value: "#f2f2ee",
        light: "#0b0b0c",
        note: null,
        group: "color",
      },
      { name: "unit", value: "8px", light: null, note: null, group: "size" },
      {
        name: "ease-out",
        value: "cubic-bezier(0.2, 0, 0, 1)",
        light: null,
        note: null,
        group: "motion",
      },
    ]);
  });

  it("本物の tokens.css から、色はすべて明の値も持って読める", () => {
    const tokens = readDesignTokens(tokensCss);
    const colors = tokens.filter((t) => t.group === "color");
    // 明暗で変わらない墨と紙 (ADR 0070) と白枠のほかは、明で宣言し直している。
    const constant = new Set(["ink", "paper", "card-frame"]);
    expect(colors.length).toBeGreaterThanOrEqual(13);
    for (const color of colors) {
      if (constant.has(color.name)) expect(color.light).toBeNull();
      else expect(color.light, color.name).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // 1 行で書いた宣言はどれも拾う (取りこぼすと見本帳から黙って消える)。
    const declared = [...cssBlock(tokensCss, ":root").matchAll(/^\s*--/gm)];
    expect(tokens).toHaveLength(declared.length);
    for (const group of ["text", "size", "line", "tile", "motion"]) {
      expect(
        tokens.some((t) => t.group === group),
        group
      ).toBe(true);
    }
  });
});

describe("tokenGroup", () => {
  it.each([
    ["accent", "#3df5d6", "color"],
    ["text-meta", "13px", "text"],
    ["tile-s", "136px", "tile"],
    ["dur-cross", "240ms", "motion"],
    ["stroke-rule", "1px", "line"],
    ["focus-offset", "3px", "line"],
    ["bar-height", "2.75rem", "size"],
  ])("%s → %s", (name, value, group) => {
    expect(tokenGroup(name, value)).toBe(group);
  });
});

describe("contrastRatio", () => {
  it("白と黒は 21:1、同じ色は 1:1", () => {
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#3df5d6", "#3df5d6")).toBeCloseTo(1, 5);
  });

  it("#rrggbb でない値には比を出さない", () => {
    expect(contrastRatio("transparent", "#000000")).toBeNull();
  });
});
