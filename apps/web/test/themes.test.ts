import { describe, expect, it } from "vitest";

import { contrastRatio } from "../src/lib/ui/design-tokens";
import {
  DEFAULT_THEME_NAME,
  LIGHT_THEME_NAME,
  PALETTES,
  THEME_NAMES,
  THEME_OPTIONS,
  shadowBaseFor,
  createThemeData,
  resolveThemeName,
  siteThemeData,
  INK_PALETTE,
  PAPER_PALETTE,
} from "../src/scripts/editor/themes";

const INK = { scheme: "dark", bg: "#0b0b0c", fg: "#f2f2ee" } as const;
const PAPER = { scheme: "light", bg: "#f6f6f1", fg: "#0b0b0c" } as const;

describe("エディタのテーマ", () => {
  it("どのテーマでも背景は完全な透明", () => {
    // これが崩れるとスケッチがエディタの領域に隠れる (要件 3.1 の前提)。
    const all = [
      siteThemeData(INK),
      siteThemeData(PAPER),
      ...Object.values(PALETTES).map((palette) => createThemeData(palette)),
    ];
    for (const theme of all) {
      expect(theme.colors["editor.background"]).toBe("#00000000");
    }
  });

  it("パレットの色をトークンの色として持ち込む", () => {
    const theme = createThemeData(PALETTES["dracula"]!);
    const keyword = theme.rules.find((rule) => rule.token === "keyword");
    expect(keyword?.foreground).toBe("FF79C6");
  });

  it("前景色は未指定なら既定色にする", () => {
    const withForeground = createThemeData(PALETTES["nord"]!);
    const withoutForeground = createThemeData(PALETTES["monokai"]!);
    expect(withForeground.colors["editor.foreground"]).toBe("#D8DEE9");
    expect(withoutForeground.colors["editor.foreground"]).toBe("#F8F8F2");
  });

  it("カーソル行の色はパレットが指定したときだけ差し替える", () => {
    const overridden = createThemeData(PALETTES["cyberpunk"]!);
    const inherited = createThemeData(PALETTES["monokai"]!);
    expect(overridden.colors["editor.lineHighlightBackground"]).toBe(
      "#ff2a6d10"
    );
    expect(inherited.colors["editor.lineHighlightBackground"]).toBe(
      "#ffffff08"
    );
  });

  it("テーマ名の一覧は既定テーマを先頭に、パレットを重複なく並べる", () => {
    expect(THEME_NAMES[0]).toBe(DEFAULT_THEME_NAME);
    expect(THEME_NAMES).toHaveLength(Object.keys(PALETTES).length + 1);
    expect(new Set(THEME_NAMES).size).toBe(THEME_NAMES.length);
  });

  it("設定パネルの選択肢は登録済みのテーマと過不足なく一致する", () => {
    // パレットを足して選択肢に書き忘れると誰も選べず、逆に選択肢だけ足すと
    // 「選べるのに Monaco に無いテーマ」になってエディタの色が消える。
    expect(THEME_OPTIONS.map((option) => option.value).sort()).toEqual(
      [...THEME_NAMES].sort()
    );
  });

  it("明るい地の既定の配色は明るい土台で、白の半透明を使わない", () => {
    const light = siteThemeData(PAPER);
    expect(light.base).toBe("vs");
    expect(siteThemeData(INK).base).toBe("vs-dark");
    const translucentWhite = Object.values(light.colors).filter((value) =>
      value.toLowerCase().startsWith("#ffffff")
    );
    expect(translucentWhite).toEqual([]);
  });

  it.each([
    ["ティール", INK, INK_PALETTE],
    ["ライト", PAPER, PAPER_PALETTE],
  ])("%s では既定の配色をそのまま使う", (_name, ground, palette) => {
    const lower = (value: unknown) => JSON.stringify(value).toLowerCase();
    expect(lower(siteThemeData(ground).rules)).toBe(
      lower(createThemeData(palette, ground.scheme).rules)
    );
  });

  it("中間の明るさの地でも、構文色が影 (地の色) の上で読める", () => {
    for (const ground of [
      { scheme: "dark", bg: "#6a4a4a", fg: "#ffffff" },
      { scheme: "light", bg: "#8a9ab0", fg: "#000000" },
    ] as const) {
      const { rules, colors } = siteThemeData(ground);
      const text = [
        ...rules.map((rule) => `#${rule.foreground}`),
        colors["editorLineNumber.foreground"]!,
      ];
      for (const color of text) {
        expect(contrastRatio(color, ground.bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("明暗で読み替えるのは既定テーマだけ", () => {
    expect(resolveThemeName(DEFAULT_THEME_NAME, "light")).toBe(
      LIGHT_THEME_NAME
    );
    expect(resolveThemeName(DEFAULT_THEME_NAME, "dark")).toBe(
      DEFAULT_THEME_NAME
    );
    expect(resolveThemeName("monokai", "light")).toBe("monokai");
  });

  it("明の版の名前は設定の選択肢に出さない (保存値は既定テーマの名前のまま)", () => {
    expect(THEME_NAMES).not.toContain(LIGHT_THEME_NAME);
  });

  it("影の色は既定テーマだけサイトの地に従い、ほかのテーマは墨のまま", () => {
    expect(shadowBaseFor(DEFAULT_THEME_NAME)).toBe("--bg");
    for (const name of Object.keys(PALETTES)) {
      expect(shadowBaseFor(name)).toBe("--ink");
    }
  });
});
