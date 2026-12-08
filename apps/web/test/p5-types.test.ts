/**
 * p5.js の型定義をエディタへ配る前処理 (vite/p5-types.ts) の単体テスト。
 *
 * 実際に補完が出るかは E2E (e2e/completion.spec.ts) が見る。ここで見るのは
 * ブラウザを立てずに確かめられる 3 つ:
 *
 * - JSDoc だけを落として**宣言は 1 文字も変えない**こと
 * - パッケージの構成をそのまま URL に写すこと (相対 import の解決がこれに乗る)
 * - 型定義の出どころが、既定テンプレートが CDN から読む p5 と同じ版であること
 */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { P5_VERSION } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  collectP5TypeFiles,
  extraLibPath,
  resolveP5PackageDirectory,
  stripJsDoc,
  stripWindowInterfaceJsDoc,
} from "../vite/p5-types";

describe("stripJsDoc", () => {
  it("JSDoc は行ごと消え、宣言のインデントは残る", () => {
    const source = [
      "declare global {",
      "    /**",
      "     *   Draws a circle.",
      "     */",
      "    function circle(x: number, y: number, d: number): void;",
      "}",
      "",
    ].join("\n");

    expect(stripJsDoc(source)).toBe(
      [
        "declare global {",
        "    function circle(x: number, y: number, d: number): void;",
        "}",
        "",
      ].join("\n")
    );
  });

  it("通常のコメントは残す (落とすのは JSDoc だけ)", () => {
    const source = [
      "// This file was auto-generated.",
      "/* eslint-disable */",
      "declare const x: number;",
      "",
    ].join("\n");

    expect(stripJsDoc(source)).toBe(source);
  });

  it("JSDoc を持たないファイルは 1 文字も変わらない", () => {
    const source =
      "import p5 = require('./index');\ndeclare module './index' {}\n";

    expect(stripJsDoc(source)).toBe(source);
  });

  it("文字列リテラルの中の JSDoc 記号はコメントの境界にしない", () => {
    // 単純な置換だと `'/**'` からコメントが始まったことにされ、
    // そこから次の `*/` までが丸ごと消える。
    const source = [
      "type OPEN = '/**';",
      "type CLOSE = '*/';",
      "/** 消える説明 */",
      "declare const y: number;",
      "",
    ].join("\n");

    expect(stripJsDoc(source)).toBe(
      [
        "type OPEN = '/**';",
        "type CLOSE = '*/';",
        "declare const y: number;",
        "",
      ].join("\n")
    );
  });

  it("宣言が同じ行に続く JSDoc はインデントを崩さない", () => {
    const source = "    /** 説明 */ declare const z: number;\n";

    expect(stripJsDoc(source)).toBe("     declare const z: number;\n");
  });
});

describe("stripWindowInterfaceJsDoc", () => {
  const source = [
    "import P5 from './p5.js';",
    "declare global {",
    "interface Window {",
    "/**",
    " * Sets the fill color.",
    " */",
    "fill(v: number): P5.Color;",
    "}",
    "",
    "/**",
    " * Sets the fill color.",
    " */",
    "function fill(v: number): P5.Color;",
    "}",
    "",
  ].join("\n");

  it("Window の中だけ説明文を落とし、素のグローバル宣言には残す", () => {
    expect(stripWindowInterfaceJsDoc(source)).toBe(
      [
        "import P5 from './p5.js';",
        "declare global {",
        "interface Window {",
        "fill(v: number): P5.Color;",
        "}",
        "",
        "/**",
        " * Sets the fill color.",
        " */",
        "function fill(v: number): P5.Color;",
        "}",
        "",
      ].join("\n")
    );
  });

  it("Window のブロックが見つからなければ何も落とさない", () => {
    const withoutWindow = source.replace("interface Window {", "interface W {");

    expect(stripWindowInterfaceJsDoc(withoutWindow)).toBe(withoutWindow);
  });
});

describe("extraLibPath", () => {
  it("パッケージ内の相対パスをそのまま URL に写す", () => {
    expect(extraLibPath(join("types", "global.d.ts"))).toBe(
      "file:///node_modules/p5/types/global.d.ts"
    );
  });
});

describe("collectP5TypeFiles", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "p5-types-"));
    mkdirSync(join(directory, "types"), { recursive: true });
    mkdirSync(join(directory, "dist"), { recursive: true });

    writeFileSync(
      join(directory, "types", "global.d.ts"),
      [
        "import P5 from './p5.js';",
        "declare global {",
        "interface Window {",
        "/** Window 側の説明 */",
        "fill(v: number): P5.Color;",
        "}",
        "/**",
        " * Sets the fill color.",
        " */",
        "function fill(v: number): P5.Color;",
        "}",
        "",
      ].join("\n")
    );
    writeFileSync(
      join(directory, "types", "p5.d.ts"),
      ["/**", " * The p5 class.", " */", "declare class p5 {}", ""].join("\n")
    );
    writeFileSync(join(directory, "dist", "app.d.ts"), "// 積まない\n");
    writeFileSync(join(directory, "README.md"), "積まない\n");
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("types/ の d.ts だけを名前順に集める", () => {
    const files = collectP5TypeFiles(directory);

    expect(files.map((file) => file.filePath)).toEqual([
      "file:///node_modules/p5/types/global.d.ts",
      "file:///node_modules/p5/types/p5.d.ts",
    ]);
  });

  it("global.d.ts はグローバル宣言の説明文だけ残す", () => {
    const global = contentOf(collectP5TypeFiles(directory), "global.d.ts");

    expect(global).not.toContain("Window 側の説明");
    // ホバーの説明文はここから出るので残す。
    expect(global).toContain("Sets the fill color.");
    expect(global).toContain("function fill(v: number): P5.Color;");
  });

  it("p5.d.ts は説明文を落とし、宣言は残す", () => {
    const p5 = contentOf(collectP5TypeFiles(directory), "p5.d.ts");

    expect(p5).not.toContain("The p5 class.");
    expect(p5).toContain("declare class p5 {}");
  });
});

describe("手元に入っている p5", () => {
  const packageDirectory = resolveP5PackageDirectory();

  it("既定テンプレートが CDN から読む版と同じ", () => {
    // 実行は CDN の P5_VERSION、補完は node_modules の型定義。lockfile だけが
    // 古いまま残るとここがずれ、補完が別の版の API を出す (ADR 0030)。
    const manifest = JSON.parse(
      readFileSync(join(packageDirectory, "package.json"), "utf8")
    ) as { version: string };

    expect(manifest.version).toBe(P5_VERSION);
  });

  it("global.d.ts の Window の説明文を実際に落とせている", () => {
    // 生成元の形が変わると、stripWindowInterfaceJsDoc は黙って全部残す側へ倒れる
    // (補完は壊れないが 170KB → 300KB 近くに膨らむ)。版を上げたときにここで気付く。
    const raw = readFileSync(
      join(packageDirectory, "types", "global.d.ts"),
      "utf8"
    );
    const global = contentOf(
      collectP5TypeFiles(packageDirectory),
      "global.d.ts"
    );

    expect(global.length).toBeLessThan(raw.length * 0.75);
    expect(global).toMatch(/\*\/\nfunction fill\(/);
  });

  describe("説明文のリファレンスへのリンク (Issue #195)", () => {
    const global = contentOf(
      collectP5TypeFiles(packageDirectory),
      "global.d.ts"
    );

    it("閉じたタグの相対リンクは 1 つも残っていない", () => {
      // 書き換えの正規表現とは別に、ゆるく検出する。残っているのは上流の説明文で
      // 形が崩れたタグ (閉じていない・引用符が欠けている) だけのはず。
      const leftovers = global.match(
        /<a\b[^<>]*\bhref\s*=\s*"(?:#\/|\/reference\/)[^"<>]*"[^<>]*>[^<]*<\/a\s*>/g
      );

      expect(leftovers).toBeNull();
    });

    it("書き換えたリンクは公式サイトの今の形をしている", () => {
      const urls = [
        ...global.matchAll(/\]\((https:\/\/p5js\.org\/reference\/[^)]*)\)/g),
      ].map((match) => match[1]);

      // 版を上げて説明文のリンクの書き方が変わると、書き換えが 0 件に倒れる。
      expect(urls.length).toBeGreaterThan(1000);
      for (const url of urls) {
        expect(url).toMatch(
          /^https:\/\/p5js\.org\/reference\/(?:p5\/constants\/[A-Z][A-Z0-9_]*|p5\/(?:p5\.)?[\w$]+|p5\.[\w$]+\/[\w$]+)\/$/
        );
      }
    });

    it("fill の説明文に colorMode() のリンクが入る", () => {
      const fillDoc = global.slice(
        global.lastIndexOf("/**", global.search(/\nfunction fill\(/)),
        global.search(/\nfunction fill\(/)
      );

      expect(fillDoc).toContain(
        "[colorMode()](https://p5js.org/reference/p5/colorMode/)"
      );
    });
  });
});

function contentOf(
  files: readonly { filePath: string; content: string }[],
  relativePath: string
): string {
  const file = files.find((candidate) =>
    candidate.filePath.endsWith(`/${relativePath}`)
  );
  if (file === undefined) throw new Error(`${relativePath} が集まっていない`);
  return file.content;
}
