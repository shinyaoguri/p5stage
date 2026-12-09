/**
 * サイトの明暗の決め方 (#482 / ADR 0070)。覚えた値が正しければそれ、無ければ端末に従う。
 */

import { describe, expect, it } from "vitest";

import {
  COLOR_SCHEMES,
  COLOR_SCHEME_LABELS,
  DEFAULT_COLOR_SCHEME,
  resolveColorScheme,
  resolveColorSchemeChoice,
  schemeAttribute,
} from "../src/lib/color-scheme";

describe("resolveColorSchemeChoice", () => {
  it("何も覚えていなければ端末に従う", () => {
    expect(DEFAULT_COLOR_SCHEME).toBe("system");
    expect(resolveColorSchemeChoice(null)).toBe("system");
  });

  it("覚えた値を使う", () => {
    for (const choice of COLOR_SCHEMES) {
      expect(resolveColorSchemeChoice(choice)).toBe(choice);
    }
  });

  it("正しくない値は採らず、端末に従うに戻す", () => {
    expect(resolveColorSchemeChoice("")).toBe("system");
    expect(resolveColorSchemeChoice("Light")).toBe("system");
    expect(resolveColorSchemeChoice("auto")).toBe("system");
    expect(resolveColorSchemeChoice("toString")).toBe("system");
  });
});

describe("resolveColorScheme", () => {
  it("端末に従うなら端末の明暗になる", () => {
    expect(resolveColorScheme("system", true)).toBe("light");
    expect(resolveColorScheme("system", false)).toBe("dark");
  });

  it("選んだ明暗は端末の設定に左右されない", () => {
    expect(resolveColorScheme("light", false)).toBe("light");
    expect(resolveColorScheme("dark", true)).toBe("dark");
  });
});

describe("schemeAttribute", () => {
  it("端末に従うときは属性を外し、メディアクエリに任せる", () => {
    expect(schemeAttribute("system")).toBeNull();
  });

  it("選んだ明暗はそのまま属性にする", () => {
    expect(schemeAttribute("light")).toBe("light");
    expect(schemeAttribute("dark")).toBe("dark");
  });
});

describe("COLOR_SCHEME_LABELS", () => {
  it("3 つの選択肢すべてに名前がある", () => {
    expect(Object.keys(COLOR_SCHEME_LABELS).sort()).toEqual(
      [...COLOR_SCHEMES].sort()
    );
  });
});
