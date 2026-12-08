/**
 * 色の値の色見本 (Issue #193) の読み取りと書き戻し。
 *
 * 色見本が実際に出て、ピッカーで選ぶと書き換わるかは E2E (e2e/color-swatch.spec.ts) が
 * 見る。ここで固定するのはブラウザを立てずに確かめられる 3 つ。
 *
 * - **どこに出すか**。引数の形ごとに正しい色で読めること。変数・式・コメントや文字列の
 *   中・範囲の外・数の合わない並びには出さないこと (嘘の色を見せない)
 * - **数値を色と読んでよいか**。`colorMode` を切り替えた作品では数値に出さない
 * - **書き戻し**。ピッカーの色を元の書き方 (数値 / 16 進 / `rgb()` / `hsl()`) に戻し、
 *   同じ色なら元の文字に触れない
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_SKETCH_FILES } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  COLOR_FUNCTIONS,
  colorPresentation,
  findColorLiterals,
  usesCustomColorMode,
  type Rgba,
} from "../src/scripts/editor/color-swatch";
import { resolveP5PackageDirectory } from "../vite/p5-types";

/** 手元の p5 の型定義 (グローバル)。 */
const P5_GLOBALS = readFileSync(
  join(resolveP5PackageDirectory(), "types", "global.d.ts"),
  "utf8"
);

/** 0〜255 の成分で色を作る。 */
function rgba(red: number, green: number, blue: number, alpha = 255): Rgba {
  return {
    red: red / 255,
    green: green / 255,
    blue: blue / 255,
    alpha: alpha / 255,
  };
}

/** 色を 0〜255 の整数に丸めて並べる (比べやすくするため)。 */
function bytes(color: Rgba): number[] {
  return [color.red, color.green, color.blue, color.alpha].map((value) =>
    Math.round(value * 255)
  );
}

/** 既定の読み方 (数値にも出す) で、見つかった色を「書かれた文字 → 色」で並べる。 */
function colorsIn(
  source: string,
  numeric = true
): { text: string; bytes: number[] }[] {
  return findColorLiterals(source, { numeric }).map((literal) => ({
    text: source.slice(literal.start, literal.end),
    bytes: bytes(literal.color),
  }));
}

describe("COLOR_FUNCTIONS (一覧)", () => {
  it("どれも手元の p5 で、グレー・グレー + アルファ・RGB(A) の形を持つ", () => {
    // p5 の版が上がって名前や形が消えたら、ここが落ちる。
    for (const name of COLOR_FUNCTIONS) {
      const declaration = (pattern: string) =>
        new RegExp(`^function ${name}\\(${pattern}\\)`, "m").test(P5_GLOBALS);
      expect(declaration("gray: number, (alpha|a)\\?: number"), name).toBe(
        true
      );
      expect(
        declaration("v1: number, v2: number, v3: number, (alpha|a)\\?: number"),
        name
      ).toBe(true);
    }
  });

  it("突き合わせは、型定義に無い名前を通さない", () => {
    // 上のテストが何も見ていない (何でも通す) なら、ここが落ちる。
    expect(
      new RegExp("^function fil\\(gray: number", "m").test(P5_GLOBALS)
    ).toBe(false);
  });

  it("既定の色の読み方を変える colorMode も型定義に在る", () => {
    expect(/^function colorMode\(mode:/m.test(P5_GLOBALS)).toBe(true);
  });
});

describe("findColorLiterals (数値の引数)", () => {
  it("グレー 1 つ", () => {
    expect(colorsIn("background(20);")).toEqual([
      { text: "20", bytes: [20, 20, 20, 255] },
    ]);
  });

  it("グレー + アルファ", () => {
    expect(colorsIn("fill(255, 128);")).toEqual([
      { text: "255, 128", bytes: [255, 255, 255, 128] },
    ]);
  });

  it("RGB", () => {
    expect(colorsIn("fill(255, 120, 160);")).toEqual([
      { text: "255, 120, 160", bytes: [255, 120, 160, 255] },
    ]);
  });

  it("RGBA", () => {
    expect(colorsIn("stroke(0, 0, 255, 100);")).toEqual([
      { text: "0, 0, 255, 100", bytes: [0, 0, 255, 100] },
    ]);
  });

  it("対象の関数はどれも読む", () => {
    for (const name of COLOR_FUNCTIONS) {
      expect(colorsIn(`${name}(1, 2, 3)`), name).toHaveLength(1);
    }
  });

  it("境界値: 0 と 255 は読み、256 は読まない", () => {
    expect(colorsIn("fill(0, 255, 0)")).toEqual([
      { text: "0, 255, 0", bytes: [0, 255, 0, 255] },
    ]);
    expect(colorsIn("fill(256, 0, 0)")).toEqual([]);
    expect(colorsIn("fill(255, 0, 0, 256)")).toEqual([]);
  });

  it("小数を読む", () => {
    const [literal] = findColorLiterals("fill(127.5, .5, 0)", {
      numeric: true,
    });
    expect(literal?.color.red).toBeCloseTo(0.5);
    expect(literal?.color.green).toBeCloseTo(0.5 / 255);
  });

  it("範囲は引数の頭から終わりまで (括弧の内側の空白は含めない)", () => {
    const source = "fill( 1, 2, 3 );";
    const [literal] = findColorLiterals(source, { numeric: true });
    expect(literal?.start).toBe(source.indexOf("1"));
    expect(literal?.end).toBe(source.indexOf("3") + 1);
  });

  it("区切りの空白が無くても、関数名の後ろに空白があっても読む", () => {
    expect(colorsIn("fill (255,0,0)")).toEqual([
      { text: "255,0,0", bytes: [255, 0, 0, 255] },
    ]);
  });

  it("行をまたいでも位置はファイルの頭から数える", () => {
    const source = "function draw() {\n  background(0);\n  fill(9, 8, 7);\n}";
    expect(colorsIn(source).map((found) => found.text)).toEqual([
      "0",
      "9, 8, 7",
    ]);
  });

  it("変数・式の引数には出さない", () => {
    expect(colorsIn("fill(r, 0, 0)")).toEqual([]);
    expect(colorsIn("fill(255 - 1, 0, 0)")).toEqual([]);
    expect(colorsIn("fill(random(255))")).toEqual([]);
    expect(colorsIn("fill(-1)")).toEqual([]);
    expect(colorsIn("fill([255, 0, 0])")).toEqual([]);
  });

  it("数値の書き方が紛らわしいものは読まない", () => {
    for (const arg of ["1e2", "0xff", "1_0", "010", "5.", "255.", ""]) {
      expect(colorsIn(`fill(${arg})`), arg).toEqual([]);
    }
  });

  it("引数の数が合わないものには出さない", () => {
    expect(colorsIn("fill()")).toEqual([]);
    expect(colorsIn("fill(1, 2, 3, 4, 5)")).toEqual([]);
    expect(colorsIn("fill(1, 2, 3,)")).toEqual([]);
    expect(colorsIn("fill(1,, 3)")).toEqual([]);
  });

  it("引数の中のコメントや、行をまたぐ引数には出さない", () => {
    expect(colorsIn("fill(255, /* 赤 */ 0, 0)")).toEqual([]);
    expect(colorsIn("fill(255,\n  0, 0)")).toEqual([]);
  });

  it("閉じていない呼び出しには出さない", () => {
    expect(colorsIn("fill(255, 0, 0")).toEqual([]);
  });

  it("文字列とコメントの中の fill( には出さない", () => {
    expect(colorsIn('text("fill(255, 0, 0)", 10, 10);')).toEqual([]);
    expect(colorsIn("// fill(255, 0, 0)\n")).toEqual([]);
    expect(colorsIn("/* fill(255, 0, 0) */")).toEqual([]);
    expect(colorsIn("let s = `fill(255, 0, 0)`;")).toEqual([]);
  });

  it("名前の一部だけが一致する関数には出さない", () => {
    expect(colorsIn("myfill(255, 0, 0)")).toEqual([]);
    expect(colorsIn("fillRect(255, 0, 0)")).toEqual([]);
    expect(colorsIn("noFill(255)")).toEqual([]);
  });

  it("メンバとしての呼び出し (instance mode・配列の fill) には出さない", () => {
    expect(colorsIn("p.fill(255, 0, 0)")).toEqual([]);
    expect(colorsIn("new Array(3).fill(0)")).toEqual([]);
    expect(colorsIn("pg\n  .background(0)")).toEqual([]);
    expect(colorsIn("p?.fill(0)")).toEqual([]);
  });

  it("numeric が false なら数値には出さない", () => {
    expect(colorsIn("fill(255, 0, 0)", false)).toEqual([]);
  });

  it("閉じていない文字列の後ろの行も読み続ける", () => {
    expect(colorsIn("let s = 'abc\nfill(1, 2, 3)")).toEqual([
      { text: "1, 2, 3", bytes: [1, 2, 3, 255] },
    ]);
  });
});

describe("findColorLiterals (文字列)", () => {
  it("16 進の 3・4・6・8 桁", () => {
    expect(
      colorsIn(
        "fill('#fae'); fill('#fae8'); fill('#ffaaee'); fill('#ffaaee80')"
      )
    ).toEqual([
      { text: "#fae", bytes: [255, 170, 238, 255] },
      { text: "#fae8", bytes: [255, 170, 238, 136] },
      { text: "#ffaaee", bytes: [255, 170, 238, 255] },
      { text: "#ffaaee80", bytes: [255, 170, 238, 128] },
    ]);
  });

  it("範囲は引用符の内側", () => {
    const source = 'background("#141414");';
    const [literal] = findColorLiterals(source, { numeric: true });
    expect(literal?.start).toBe(source.indexOf("#"));
    expect(literal?.end).toBe(source.lastIndexOf('"'));
  });

  it("rgb() / rgba()", () => {
    expect(
      colorsIn("fill('rgb(0,255,0)'); fill('rgba(0, 255, 0, 0.25)')")
    ).toEqual([
      { text: "rgb(0,255,0)", bytes: [0, 255, 0, 255] },
      { text: "rgba(0, 255, 0, 0.25)", bytes: [0, 255, 0, 64] },
    ]);
  });

  it("hsl() / hsla()", () => {
    expect(
      colorsIn("fill('hsl(120, 100%, 50%)'); fill('hsla(0, 100%, 50%, .5)')")
    ).toEqual([
      { text: "hsl(120, 100%, 50%)", bytes: [0, 255, 0, 255] },
      { text: "hsla(0, 100%, 50%, .5)", bytes: [255, 0, 0, 128] },
    ]);
  });

  it("関数の引数でなくても出す (色の並び)", () => {
    expect(
      colorsIn("const palette = ['#e63946', \"#1d3557\"];").map(
        (found) => found.text
      )
    ).toEqual(["#e63946", "#1d3557"]);
  });

  it("colorMode を切り替えた作品 (numeric が false) でも出す", () => {
    expect(colorsIn("fill('#ff0000')", false)).toEqual([
      { text: "#ff0000", bytes: [255, 0, 0, 255] },
    ]);
  });

  it("メンバとしての呼び出しでも出す (文字列は読み違えない)", () => {
    expect(colorsIn("p.fill('#ff0000')")).toHaveLength(1);
  });

  it("中身が丸ごと色でない文字列には出さない", () => {
    for (const text of [
      "red",
      "#ff00f",
      "#ff00000",
      "#gggggg",
      " #ff0000",
      "border: 1px solid #fff",
      "rgb(256, 0, 0)",
      "rgb(0, 0, 0, 0.5)",
      "rgba(0, 0, 0)",
      "rgba(0, 0, 0, 1.5)",
      "rgb(100%, 0%, 0%)",
      "rgb(0 0 0)",
      "hsl(361, 100%, 50%)",
      "hsl(0, 101%, 50%)",
      "hsl(0, 100, 50)",
    ]) {
      expect(colorsIn(`fill('${text}')`), text).toEqual([]);
    }
  });

  it("エスケープを含む文字列・テンプレート・コメントの中には出さない", () => {
    expect(colorsIn("fill('\\x23fff')")).toEqual([]);
    expect(colorsIn("fill(`#ff0000`)")).toEqual([]);
    expect(colorsIn("// fill('#ff0000')\n")).toEqual([]);
    expect(colorsIn("/* '#ff0000' */")).toEqual([]);
  });

  it("文字列の中の引用符で、内外を取り違えない", () => {
    expect(colorsIn(`text("it's", 0, 0); fill('#ff0000');`)).toEqual([
      { text: "#ff0000", bytes: [255, 0, 0, 255] },
    ]);
  });

  it("数値と文字列が並んでいれば、両方を書かれた順に出す", () => {
    expect(
      colorsIn("background('#141414'); fill(255, 0, 0);").map(
        (found) => found.text
      )
    ).toEqual(["#141414", "255, 0, 0"]);
  });
});

describe("usesCustomColorMode", () => {
  it("colorMode を呼んでいなければ false", () => {
    expect(usesCustomColorMode("fill(255, 0, 0);")).toBe(false);
  });

  it("既定のテンプレートは false", () => {
    for (const [name, source] of Object.entries(DEFAULT_SKETCH_FILES)) {
      if (!name.endsWith(".js")) continue;
      expect(usesCustomColorMode(source), name).toBe(false);
    }
  });

  it("色空間を切り替えていれば true", () => {
    for (const call of [
      "colorMode(HSB)",
      "colorMode(HSL, 360, 100, 100)",
      "colorMode(RGBP3)",
      "colorMode(OKLCH)",
      "p.colorMode(p.HSB)",
      "pg.colorMode(HSB)",
    ]) {
      expect(usesCustomColorMode(`${call};`), call).toBe(true);
    }
  });

  it("RGB のままでも範囲を変えていれば true", () => {
    expect(usesCustomColorMode("colorMode(RGB, 1);")).toBe(true);
    expect(usesCustomColorMode("colorMode(RGB, 100, 100, 100);")).toBe(true);
    expect(usesCustomColorMode("colorMode(RGB, 255, 255, 255, 1);")).toBe(true);
  });

  it("どう読まれるか分からない呼び出しは true", () => {
    expect(usesCustomColorMode("colorMode(mode);")).toBe(true);
    expect(usesCustomColorMode("colorMode('rgb');")).toBe(true);
    expect(usesCustomColorMode("colorMode(HSB")).toBe(true);
  });

  it("既定と同じ読み方になる呼び出しは false", () => {
    for (const call of [
      "colorMode()",
      "colorMode(RGB)",
      "colorMode( RGB , 255 )",
      "colorMode(RGB, 255, 255, 255)",
      "colorMode(RGB, 255, 255, 255, 255)",
      "p.colorMode(p.RGB)",
    ]) {
      expect(usesCustomColorMode(`${call};`), call).toBe(false);
    }
  });

  it("コメントと文字列の中の colorMode は数えない", () => {
    expect(usesCustomColorMode("// colorMode(HSB)\nfill(1);")).toBe(false);
    expect(usesCustomColorMode('text("colorMode(HSB)", 0, 0);')).toBe(false);
  });
});

describe("colorPresentation (書き戻し)", () => {
  it("同じ色なら元の文字をそのまま返す (開いただけでは書き換えない)", () => {
    for (const [text, color] of [
      ["255, 0, 0", rgba(255, 0, 0)],
      ["127.5", { red: 0.5, green: 0.5, blue: 0.5, alpha: 1 }],
      ["#FAE", rgba(255, 170, 238)],
      ["rgb(0,255,0)", rgba(0, 255, 0)],
      ["hsl(160, 100%, 50%)", rgba(0, 255, 170)],
      ["0, 0, 0, 0", rgba(0, 0, 0, 0)],
    ] as const) {
      expect(colorPresentation(text, color), text).toBe(text);
    }
  });

  it("ピッカーの精度 (0〜255 の整数) に丸めて同じなら、小数も保つ", () => {
    // 127.5 はピッカーの中では 128。動かさずに書き戻しても 127.5 のまま。
    expect(colorPresentation("127.5, 0, 0", rgba(128, 0, 0))).toBe(
      "127.5, 0, 0"
    );
  });

  it("数値: RGB は RGB で、小数は整数に丸める", () => {
    expect(
      colorPresentation("255, 0, 0", {
        red: 0.1,
        green: 0.2,
        blue: 0.3,
        alpha: 1,
      })
    ).toBe("26, 51, 77");
  });

  it("数値: 区切りの書き方を保つ", () => {
    expect(colorPresentation("255,0,0", rgba(0, 0, 255))).toBe("0,0,255");
  });

  it("数値: グレーのまま選べばグレー、色を付ければ RGB に広げる", () => {
    expect(colorPresentation("20", rgba(40, 40, 40))).toBe("40");
    expect(colorPresentation("20", rgba(255, 0, 0))).toBe("255, 0, 0");
  });

  it("数値: グレー + アルファはアルファを保ち、色を付ければ RGBA に広げる", () => {
    expect(colorPresentation("255, 128", rgba(10, 10, 10, 128))).toBe(
      "10, 128"
    );
    expect(colorPresentation("255, 128", rgba(255, 0, 0, 128))).toBe(
      "255, 0, 0, 128"
    );
    // アルファを持つ形は、不透明に戻しても 255 を書く。
    expect(colorPresentation("255, 128", rgba(10, 10, 10))).toBe("10, 255");
  });

  it("数値: RGB をグレーに縮めはしない", () => {
    expect(colorPresentation("255, 0, 0", rgba(9, 9, 9))).toBe("9, 9, 9");
  });

  it("数値: 不透明でない色を選んだら、アルファを足す", () => {
    expect(colorPresentation("255, 0, 0", rgba(255, 0, 0, 64))).toBe(
      "255, 0, 0, 64"
    );
    expect(colorPresentation("20", rgba(20, 20, 20, 64))).toBe("20, 64");
  });

  it("数値: RGBA は RGBA で、境界値 0 と 255 を書く", () => {
    expect(colorPresentation("1, 2, 3, 4", rgba(0, 255, 0, 255))).toBe(
      "0, 255, 0, 255"
    );
  });

  it("16 進: 長さと大文字を保ち、短い形で書けなければ長い形にする", () => {
    expect(colorPresentation("#ff0000", rgba(0, 0, 255))).toBe("#0000ff");
    expect(colorPresentation("#FF0000", rgba(0, 0, 255))).toBe("#0000FF");
    expect(colorPresentation("#f00", rgba(0, 0, 255))).toBe("#00f");
    expect(colorPresentation("#f00", rgba(0, 0, 254))).toBe("#0000fe");
  });

  it("16 進: アルファの桁を保ち、無ければ不透明でないときだけ足す", () => {
    expect(colorPresentation("#ff000080", rgba(0, 0, 255))).toBe("#0000ffff");
    expect(colorPresentation("#ff0000", rgba(0, 0, 255, 128))).toBe(
      "#0000ff80"
    );
    expect(colorPresentation("#f008", rgba(0, 0, 255, 0))).toBe("#00f0");
  });

  it("rgb(): 区切りを保ち、不透明でなければ rgba() にする", () => {
    expect(colorPresentation("rgb(0,255,0)", rgba(255, 0, 0))).toBe(
      "rgb(255,0,0)"
    );
    expect(colorPresentation("rgb(0, 255, 0)", rgba(255, 0, 0, 128))).toBe(
      "rgba(255, 0, 0, 0.5)"
    );
    expect(colorPresentation("rgba(0, 255, 0, 0.5)", rgba(255, 0, 0))).toBe(
      "rgba(255, 0, 0, 1)"
    );
  });

  it("hsl(): hsl() で書き戻す", () => {
    expect(colorPresentation("hsl(160, 100%, 50%)", rgba(255, 0, 0))).toBe(
      "hsl(0, 100%, 50%)"
    );
    expect(colorPresentation("hsl(160, 100%, 50%)", rgba(0, 0, 255, 64))).toBe(
      "hsla(240, 100%, 50%, 0.25)"
    );
    expect(colorPresentation("hsl(0, 0%, 0%)", rgba(128, 128, 128))).toBe(
      "hsl(0, 0%, 50%)"
    );
  });

  it("書き戻した文字は、もう一度読むと選んだ色になる (ラウンドトリップ)", () => {
    const picked = rgba(12, 200, 99, 77);
    for (const original of [
      "1",
      "1, 2",
      "1, 2, 3",
      "1, 2, 3, 4",
      "#000",
      "#000000",
      "#00000000",
      "rgb(0, 0, 0)",
    ]) {
      const written = colorPresentation(original, picked);
      expect(written, original).not.toBeNull();
      // 書いた文字を元の書き方として渡し、同じ色なら触らない = 同じ色に読めている。
      expect(colorPresentation(written as string, picked), original).toBe(
        written
      );
    }
  });

  it("色として読めない元には null", () => {
    expect(colorPresentation("r, g, b", rgba(0, 0, 0))).toBeNull();
    expect(colorPresentation("red", rgba(0, 0, 0))).toBeNull();
  });
});
