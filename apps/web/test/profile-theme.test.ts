/**
 * プロフィールの見た目の上書き (#492 / ADR 0073 決定 3)。style に入る値の形と、
 * 読めない組を保存させない判定、直し方の提案、作者が選ばない色の決め方を見る。
 */

import { describe, expect, it } from "vitest";

import { contrastRatio } from "../src/lib/ui/design-tokens";
import {
  contrastIssues,
  formatRatio,
  paletteTokens,
  parseProfileTheme,
  readableFix,
  type ProfileTheme,
} from "../src/lib/users/profile-theme";

const theme: ProfileTheme = {
  light: { accent: "#00756a", bg: "#f6f6f1", fg: "#0b0b0c" },
  dark: { accent: "#3df5d6", bg: "#0b0b0c", fg: "#f2f2ee" },
  font: "body",
  radius: 0,
};

describe("parseProfileTheme", () => {
  it("形の合う値だけを通し、色は小文字にそろえる", () => {
    expect(parseProfileTheme(theme)).toEqual(theme);
    expect(
      parseProfileTheme({ ...theme, light: { ...theme.light, bg: "#F6F6F1" } })
    ).toEqual(theme);
    expect(parseProfileTheme({ ...theme, radius: 16 })?.radius).toBe(16);
  });

  it.each([
    ["url()", { light: { ...theme.light, bg: "url(https://example.com/a)" } }],
    ["色の後ろの宣言", { dark: { ...theme.dark, fg: "#ffffff;color:red" } }],
    ["3 桁の色", { light: { ...theme.light, accent: "#fff" } }],
    ["欠けた色", { light: { accent: "#000000", bg: "#ffffff" } }],
    ["片方の明暗だけ", { dark: undefined }],
    ["一覧に無い書体", { font: "Comic Sans MS" }],
    ["継いだ名前", { font: "toString" }],
    ["上限を超える丸み", { radius: 17 }],
    ["負の丸み", { radius: -1 }],
    ["小数の丸み", { radius: 1.5 }],
    ["文字の丸み", { radius: "8" }],
  ])("%s は通さない", (_, patch) => {
    expect(parseProfileTheme({ ...theme, ...patch })).toBeNull();
  });

  it.each([null, undefined, "", 1, []])("%s は通さない", (value) => {
    expect(parseProfileTheme(value)).toBeNull();
  });
});

describe("contrastIssues", () => {
  it("サイトの既定の色には何も言わない", () => {
    expect(contrastIssues(theme)).toEqual([]);
  });

  it("4.5:1 の境目で分ける (#767676 は白地で 4.54、#777777 は 4.48)", () => {
    const on = (fg: string) =>
      contrastIssues({
        ...theme,
        light: { accent: "#000000", bg: "#ffffff", fg },
      });
    expect(on("#767676")).toEqual([]);
    expect(on("#777777")).toMatchObject([{ scheme: "light", color: "fg" }]);
    expect(formatRatio(on("#777777")[0]!.ratio)).toBe("4.4:1");
  });

  it("明暗のどちらでも、文字と主色のどちらでも挙げる", () => {
    const flat = { accent: "#808080", bg: "#808080", fg: "#808080" };
    expect(
      contrastIssues({ light: flat, dark: flat }).map(
        ({ scheme, color }) => `${scheme}.${color}`
      )
    ).toEqual(["light.fg", "light.accent", "dark.fg", "dark.accent"]);
  });
});

/** 地として試す色。灰は白黒のどちらとも差が付きにくい。 */
const GROUNDS = ["#000000", "#ffffff", "#757575", "#808080", "#3df5d6"];

describe("readableFix", () => {
  it.each(GROUNDS)("%s の上で、必ず読める色を返す", (ground) => {
    for (const color of [...GROUNDS, "#ff0000", "#0000ff"]) {
      const fix = readableFix(color, ground);
      expect(
        contrastRatio(fix.color, ground),
        `${color} → ${fix.color}`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("動かす量の少ない向きを選ぶ", () => {
    expect(readableFix("#999999", "#ffffff").direction).toBe("darker");
    expect(readableFix("#666666", "#000000").direction).toBe("lighter");
  });
});

describe("paletteTokens", () => {
  it.each([
    theme.light,
    theme.dark,
    // 文字と主色が下限ぎりぎりの組。薄めると読めなくなる。
    { accent: "#767676", bg: "#ffffff", fg: "#767676" },
    { accent: "#000000", bg: "#757575", fg: "#000000" },
  ])("作者が選ばない色も 4.5:1 を保つ ($bg に $fg)", (palette) => {
    const tokens = paletteTokens(palette);
    for (const [text, ground] of [
      [tokens.muted, tokens.bg],
      [tokens.muted, tokens.surface],
      [tokens.fg, tokens.surface],
      [tokens.accent, tokens.surface],
      [tokens["on-accent"], tokens.accent],
    ] as const) {
      expect(
        contrastRatio(text, ground),
        `${text} / ${ground}`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
