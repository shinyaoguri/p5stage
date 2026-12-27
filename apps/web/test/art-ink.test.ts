import {
  LUMA_CELLS,
  LUMA_COLUMNS,
  decodeLuma,
  encodeLuma,
} from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import { InkField, hasEdge, inkOf, inkRuns } from "../src/lib/ui/art-ink";
import {
  edgeShadow,
  inkColor,
  parseComputedColor,
} from "../src/lib/ui/art-ink-colors";
import { contrastRatio } from "../src/lib/ui/design-tokens";
import {
  INK_PALETTE,
  PALETTES,
  PAPER_PALETTE,
  codeGroundFor,
} from "../src/scripts/editor/themes";

const INK = { scheme: "dark", bg: "#0b0b0c", fg: "#f2f2ee" } as const;
const PAPER = { scheme: "light", bg: "#f6f6f1", fg: "#0b0b0c" } as const;

/** 作品の明るさ (0〜1) で一面を埋める。関数なら列ごとに決める。 */
const art = (luminance: number | ((column: number) => number)) =>
  Uint8Array.from({ length: LUMA_CELLS }, (_, i) =>
    encodeLuma(
      typeof luminance === "number" ? luminance : luminance(i % LUMA_COLUMNS)
    )
  );

const at = (field: InkField, x: number) => {
  const style = field.styleAt(field.cellAt(x, 0.5));
  return [inkOf(style), hasEdge(style)];
};

describe("明るさから文字の側を決める", () => {
  it("1 バイトに詰めても、暗い側の明るさが潰れない", () => {
    expect(decodeLuma(encodeLuma(0.01))).toBeCloseTo(0.01, 3);
    expect(encodeLuma(0)).toBe(0);
    expect(encodeLuma(1)).toBe(255);
  });

  it("黒と白の境で、場所ごとに反対側の色にする", () => {
    const field = new InkField();
    expect(field.update(art((x) => (x < 80 ? 0 : 1)))).toBe(true);
    expect(at(field, 0.2)).toEqual(["light", false]);
    expect(at(field, 0.8)).toEqual(["dark", false]);
    // 境目では、どちらの色でも片側が読めない。
    expect(at(field, 0.5)[1]).toBe(true);
  });

  it("どちらの色でも読みにくい灰色には縁を付ける", () => {
    const field = new InkField();
    field.update(art(0.2));
    expect(at(field, 0.5)[1]).toBe(true);
  });

  it("細かい模様は平均で側を決め、縁を付ける", () => {
    const field = new InkField();
    field.update(art((x) => (x % 3 === 0 ? 0 : 1)));
    expect(at(field, 0.5)).toEqual(["dark", true]);
  });

  it("境目の明るさで揺れても行き来しない", () => {
    const field = new InkField();
    field.update(art(0.17));
    const [first] = at(field, 0.5);
    for (const luminance of [0.21, 0.18, 0.22, 0.17]) {
      field.update(art(luminance));
      expect(at(field, 0.5)[0]).toBe(first);
    }
  });

  it("少し離れたら 2 回続いてから、読めないほど離れたらすぐに替える", () => {
    const field = new InkField();
    field.update(art(0.1));
    field.update(art(0.26));
    expect(at(field, 0.5)[0]).toBe("light");
    field.update(art(0.26));
    expect(at(field, 0.5)[0]).toBe("dark");
    field.update(art(0));
    expect(at(field, 0.5)[0]).toBe("light");
  });

  it("変わらなければ、塗り直しを求めない", () => {
    const field = new InkField();
    field.update(art(0.5));
    expect(field.update(art(0.5))).toBe(false);
  });

  it("明るさが分からなければ、元の側のまま縁を付ける", () => {
    const field = new InkField();
    field.assume("dark");
    expect(at(field, 0.5)).toEqual(["dark", true]);
  });

  it("実行面の外は端のマスに従う", () => {
    const field = new InkField();
    field.update(art((x) => (x < 80 ? 0 : 1)));
    expect(at(field, -1)[0]).toBe("light");
    expect(at(field, 2)[0]).toBe("dark");
  });
});

describe("1 行を塗り方で分ける", () => {
  const halves = (share: number) => (share < 0.5 ? 0 : 2);

  it("途中で色が変わる", () => {
    expect(inkRuns("abcdef", halves)).toEqual([
      { start: 0, end: 3, style: 0 },
      { start: 3, end: 6, style: 2 },
    ]);
  });

  it("全角の字は 2 つ分の幅で数える", () => {
    expect(inkRuns("あabcd", halves)).toEqual([
      { start: 0, end: 2, style: 0 },
      { start: 2, end: 5, style: 2 },
    ]);
  });

  it("空白では分けず、空白だけの並びは塗らない", () => {
    expect(inkRuns("ab    ", halves)).toEqual([{ start: 0, end: 6, style: 0 }]);
    expect(inkRuns("   ", halves)).toEqual([]);
  });

  it("絵文字の途中で切らない", () => {
    expect(inkRuns("a🎨b", halves).map((run) => run.end)).toEqual([1, 4]);
  });
});

describe("両側の色", () => {
  const palettes = {
    ...PALETTES,
    ink: INK_PALETTE,
    paper: PAPER_PALETTE,
  };

  it.each(Object.entries(palettes))(
    "%s の構文色は、どちらの側でも、作品がやや灰色に寄っても 4.5:1 を保つ",
    (name, palette) => {
      const base = name === "paper" ? PAPER : codeGroundFor(name, INK);
      for (const value of Object.values(palette)) {
        if (value.startsWith("#")) continue;
        const color = `#${value}`;
        expect(
          contrastRatio(inkColor(color, "light", base), "#404040")
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(inkColor(color, "dark", base), "#b8b8b8")
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  );

  it("本文の白は、灰色ではなく墨に替える", () => {
    expect(inkColor("#F2F2EE", "dark", INK)).toBe("#0b0b0c");
    expect(inkColor("#f2f2ee", "light", INK)).toBe("#f2f2ee");
  });

  it("縁はぼかさない", () => {
    const shadows = edgeShadow("#0b0b0c").split(", ");
    expect(shadows).toHaveLength(8);
    for (const shadow of shadows) expect(shadow).toMatch(/px 0 #0b0b0c$/);
  });

  it("計算値の色を読む", () => {
    expect(parseComputedColor("rgb(242, 242, 238)")).toEqual({
      hex: "#f2f2ee",
      alpha: 1,
    });
    expect(parseComputedColor("color(srgb 1 0.5 0 / 0.7)")).toEqual({
      hex: "#ff8000",
      alpha: 0.7,
    });
    expect(parseComputedColor("oklch(0.7 0.1 20)")).toBeNull();
  });
});
