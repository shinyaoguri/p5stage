/**
 * サイトのテーマ (#1298 / ADR 1298)。どんな 3 色を選んでも文字が読めることと、覚えた値の
 * 読み取りを見る。画面での選び方は e2e/theme.spec.ts。
 */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  CUSTOM_THEME_ID,
  DEFAULT_THEME,
  THEME_TOKENS,
  parseTheme,
  readableOn,
  serializeTheme,
  themeColors,
  themePaint,
  themeScheme,
  themeTokens,
  type ThemeColors,
} from "../src/lib/theme";
import { THEMES } from "../src/lib/theme-presets";
import { contrastRatio, readDesignTokens } from "../src/lib/ui/design-tokens";

const tokens = readDesignTokens(
  readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8")
);

const TEXT = [
  "fg",
  "muted",
  "accent",
  "live",
  "danger",
  "ok",
  "info",
  "warn",
] as const;

/** 読めない組をすべて挙げる。 */
function unreadable(colors: ThemeColors): string[] {
  const t = themeTokens(colors);
  const pairs = [
    ...TEXT.flatMap((name) => [
      [name, "bg"] as const,
      [name, "surface"] as const,
    ]),
    ["on-accent", "accent"] as const,
    ["on-live", "live"] as const,
  ];
  return pairs
    .filter(([text, ground]) => !(contrastRatio(t[text], t[ground])! >= 4.5))
    .map(([text, ground]) => `${JSON.stringify(colors)} ${text}/${ground}`);
}

/** 2 色の見た目の離れ具合 (OKLab での距離)。0.02 ほどから違いに気付ける。 */
function distance(a: string, b: string): number {
  const oklab = (hex: string) => {
    const linear = (at: number) => {
      const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const [r, g, b] = [linear(1), linear(3), linear(5)];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [from, to] = [oklab(a), oklab(b)];
  return Math.hypot(...from.map((value, i) => value - to[i]!));
}

/** これより近い色は、見分けが付かないものとして落とす。 */
const MIN_DISTANCE = 0.06;

describe("用意したテーマ", () => {
  it("既定はティールで、名前と id が重ならない", () => {
    expect(THEMES[0].id).toBe(DEFAULT_THEME.id);
    expect(new Set(THEMES.map(({ id }) => id)).size).toBe(THEMES.length);
    expect(new Set(THEMES.map(({ label }) => label.ja)).size).toBe(
      THEMES.length
    );
    expect(new Set(THEMES.map(({ label }) => label.en)).size).toBe(
      THEMES.length
    );
  });

  it.each(THEMES)("$label.ja は選んだ 3 色のまま読める", ({ colors }) => {
    expect(themeTokens(colors)).toMatchObject(colors);
    expect(unreadable(colors)).toEqual([]);
  });

  it.each(THEMES)("$label.ja は色と分類が一覧の決まりに合う", (theme) => {
    for (const color of Object.values(theme.colors)) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
    }
    if (theme.group !== "color") {
      expect(themeScheme(theme.colors)).toBe(theme.group);
    }
  });

  it.each(THEMES)(
    "$label.ja の主色は、意味を持つ色と紛れない",
    ({ colors }) => {
      const t = themeTokens(colors);
      const close = (["live", "danger", "ok", "info", "warn"] as const).filter(
        (name) => distance(t.accent, t[name]) < MIN_DISTANCE
      );
      expect(close).toEqual([]);
    }
  );

  it.each(THEMES)("$label.ja は、ほかのテーマと見分けが付く", (theme) => {
    const close = THEMES.filter(
      ({ id, colors }) =>
        id !== theme.id &&
        distance(colors.bg, theme.colors.bg) < MIN_DISTANCE &&
        distance(colors.accent, theme.colors.accent) < MIN_DISTANCE
    );
    expect(close.map(({ label }) => label)).toEqual([]);
  });

  it.each([
    ["teal", "value"],
    ["light", "light"],
  ] as const)("%s は tokens.css の値と同じ 3 色を持つ", (id, column) => {
    const css = Object.fromEntries(tokens.map((t) => [t.name, t[column]]));
    const { bg, fg, accent } = css;
    expect(themeColors({ id, custom: null })).toEqual({ bg, fg, accent });
    expect(themePaint({ id, custom: null }).tokens).toBeNull();
  });
});

describe("自分の色", () => {
  it("どの地・文字・主色の組でも、文字がすべて 4.5:1 以上になる", () => {
    const levels = ["00", "40", "77", "80", "bb", "ff"];
    const colors = levels.flatMap((r) =>
      levels.flatMap((g) => levels.map((b) => `#${r}${g}${b}`))
    );
    // 地は全部、文字と主色は離れた色を順に当てる。
    const failed = colors.flatMap((bg, i) =>
      [
        "#000000",
        "#ffffff",
        bg,
        colors[(i * 37 + 11) % colors.length]!,
      ].flatMap((fg, j) =>
        unreadable({
          bg,
          fg,
          accent: colors[(i * 53 + j * 71) % colors.length]!,
        })
      )
    );
    expect(failed).toEqual([]);
  });

  it("地は選んだ色のまま使い、読めない文字だけを寄せる", () => {
    const t = themeTokens({ bg: "#ffffff", fg: "#111111", accent: "#ffff00" });
    expect(t.bg).toBe("#ffffff");
    expect(t.fg).toBe("#111111");
    expect(t.accent).not.toBe("#ffff00");
  });

  it("地が明るいか暗いかは、文字が読める側で決める", () => {
    const scheme = (bg: string, fg: string) =>
      themeScheme({ bg, fg, accent: fg });
    expect(scheme("#ffffff", "#000000")).toBe("light");
    expect(scheme("#000000", "#ffffff")).toBe("dark");
    // 地と文字に同じ色を選んでも、読める方になる
    expect(scheme("#ffffff", "#ffffff")).toBe("light");
    expect(scheme("#000000", "#000000")).toBe("dark");
  });

  it("読めている色はそのまま返す", () => {
    expect(readableOn("#c7b8ff", { scheme: "dark", bg: "#0b0b0c" })).toBe(
      "#c7b8ff"
    );
  });
});

describe("覚えた値", () => {
  const custom = { bg: "#102030", fg: "#f0f0f0", accent: "#ff8800" };

  it("書いた値を読み戻す。ほかのテーマに移っても自分の色は残す", () => {
    for (const choice of [
      DEFAULT_THEME,
      { id: "rose", custom: null },
      { id: CUSTOM_THEME_ID, custom },
      { id: "lime", custom },
    ] as const) {
      expect(parseTheme(serializeTheme(choice))).toEqual(choice);
    }
  });

  it("組んだトークンも一緒に覚える (描画の前に当てるため)", () => {
    const stored = JSON.parse(
      serializeTheme({ id: CUSTOM_THEME_ID, custom })
    ) as { scheme: string; tokens: object };
    expect(stored.scheme).toBe("dark");
    expect(Object.keys(stored.tokens).sort()).toEqual([...THEME_TOKENS].sort());
  });

  it("何も覚えていなければティール。前の「ライト」だけを引き継ぐ", () => {
    expect(parseTheme(null)).toEqual(DEFAULT_THEME);
    expect(parseTheme(null, "light").id).toBe("light");
    expect(parseTheme(null, "dark")).toEqual(DEFAULT_THEME);
    expect(parseTheme(null, "system")).toEqual(DEFAULT_THEME);
    expect(parseTheme('{"id":"lime"}', "light").id).toBe("lime");
  });

  it.each([
    "",
    "light",
    "null",
    "[]",
    '{"id":"unknown"}',
    '{"id":"custom"}',
    '{"id":"custom","custom":{"bg":"red","fg":"#ffffff","accent":"#ffffff"}}',
    '{"id":"custom","custom":{"bg":"#000000;x","fg":"#ffffff","accent":"#ffffff"}}',
  ])("形の違う値 %s は採らない", (stored) => {
    expect(parseTheme(stored)).toEqual(DEFAULT_THEME);
  });
});
