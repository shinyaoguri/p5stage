/**
 * p5.js 本体に同梱された型定義を Monaco の言語サービスへ渡せる形にして配る
 * Vite プラグイン (Issue #104)。
 *
 * エディタは `virtual:p5-types` を動的 import して、返ってきた各ファイルを
 * `javascriptDefaults.addExtraLib(content, filePath)` へ流す。
 *
 * 設計は ADR 0021、型定義の出どころを `@types/p5` (1.x) から p5 本体 (2.x) へ
 * 移したのは ADR 0030。要点は 3 つ。
 *
 * - **型定義は、既定テンプレートが CDN から読む p5 と同じ版から取る**。p5 は
 *   `@p5stage/shared` の devDependency で、`P5_VERSION` もそこから導く。
 *   実行と補完の版がずれない
 * - **1 ファイルへ平坦化しない**。`global.d.ts` は `import P5 from './p5.js'` で
 *   `p5.d.ts` を引く。パッケージ内の相対パスを保ったまま渡し、
 *   TypeScript 自身のモジュール解決に辿らせる
 * - **説明文 (JSDoc) はグローバル宣言にだけ残す**。`global.d.ts` は同じ説明文を
 *   `interface Window` と素のグローバル宣言 (`function fill(...)`) の両方に
 *   持っていて、スケッチの `fill` のホバーに出るのは後者。`p5.d.ts` 側はクラスの
 *   メンバの説明文で、名前と型が出れば大体足りる。全部残すと 474KB (gzip)、
 *   この配分で 170KB
 * - **説明文のリファレンスへのリンクは Markdown のリンクに書き換える**
 *   (Issue #195、`p5-reference-links.ts`)。HTML のままだとホバーで文字になる
 */

import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, relative, sep } from "node:path";

import type { Plugin } from "vite";

import { GLOBAL_TYPES } from "../src/scripts/editor/reference-data";
import { collectSections, referenceIndex } from "./p5-reference";
import { linkP5References } from "./p5-reference-links";

/** エディタ側が import する ID。 */
export const P5_TYPES_MODULE_ID = "virtual:p5-types";

/** Rollup の慣習どおり、解決後の ID は `\0` で始めて他のプラグインに触らせない。 */
const RESOLVED_MODULE_ID = `\0${P5_TYPES_MODULE_ID}`;

/** `addExtraLib` に渡す 1 ファイル。 */
export interface P5TypeFile {
  /** `file:///node_modules/p5/types/...`。相対 import の解決の基点になる。 */
  readonly filePath: string;
  readonly content: string;
}

/** extraLib の URL の基点。パッケージ内の `types/` 以下をここへ写す。 */
const EXTRA_LIB_ROOT = "file:///node_modules/p5/";

/**
 * パッケージ内の相対パスを extraLib の URL にする。
 *
 * `global.d.ts` は `./p5.js` を相対 import する。**この階層をそのまま写さないと
 * 解決できない**ので、URL もパッケージの構成に揃える。
 */
export function extraLibPath(relativePath: string): string {
  return `${EXTRA_LIB_ROOT}${relativePath.split(sep).join(posix.sep)}`;
}

/**
 * `global.d.ts` の `interface Window { ... }` の中だけ JSDoc を落とす。
 *
 * 同じ説明文が後ろの素のグローバル宣言にもあり、スケッチから見えるのはそちら。
 * 生成元の形が変わってブロックを見つけられなければ、何も落とさず全部残す
 * (重くなるだけで、補完もホバーも壊れない)。
 */
export function stripWindowInterfaceJsDoc(source: string): string {
  const open = /^interface Window \{\r?$/m.exec(source);
  if (open === null) return source;
  const closePattern = /^\}\r?$/gm;
  closePattern.lastIndex = open.index + open[0].length;
  const close = closePattern.exec(source);
  if (close === null) return source;
  const end = close.index + close[0].length;
  return (
    source.slice(0, open.index) +
    stripJsDoc(source.slice(open.index, end)) +
    source.slice(end)
  );
}

/**
 * JSDoc (`/** ... *\/`) を落とす。通常のコメント (`//` と `/* *\/`) は残す。
 *
 * 単純な置換ではなく 1 文字ずつ見るのは、文字列リテラルに入った `/**` や `*\/` を
 * コメントの境界と読み違えないため。d.ts には正規表現リテラルが出ないので、
 * 見分けるのは文字列・テンプレート・コメントの 4 種で足りる。
 */
export function stripJsDoc(source: string): string {
  let out = "";
  let index = 0;

  while (index < source.length) {
    const char = source[index] as string;

    if (char === '"' || char === "'" || char === "`") {
      const end = scanStringEnd(source, index);
      out += source.slice(index, end);
      index = end;
      continue;
    }

    if (char === "/" && source[index + 1] === "/") {
      const newline = source.indexOf("\n", index);
      const end = newline === -1 ? source.length : newline;
      out += source.slice(index, end);
      index = end;
      continue;
    }

    if (char === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      const end = close === -1 ? source.length : close + 2;
      if (source[index + 2] !== "*") {
        out += source.slice(index, end);
        index = end;
        continue;
      }
      // JSDoc。**行ごと消す**。ブロックだけ抜くと、前のインデントと後ろの改行が
      // 残って空行になる。行末で終わっているときだけインデントを削るのは、
      // `/** 略 */ foo` のように後ろに宣言が続く形を潰さないため。
      const afterComment = source[end] === "\r" ? end + 1 : end;
      const endsLine = source[afterComment] === "\n";
      if (endsLine) {
        out = out.replace(/[ \t]*$/, "");
        index = afterComment + 1;
      } else {
        index = end;
      }
      continue;
    }

    out += char;
    index += 1;
  }

  return out;
}

/** 文字列・テンプレートリテラルの終端 (閉じ記号の次) を返す。 */
function scanStringEnd(source: string, start: number): number {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    // テンプレート以外は行をまたがない。閉じ忘れで残りを丸ごと飲まないようにする。
    if (char === "\n" && quote !== "`") return index;
    index += 1;
  }
  return source.length;
}

/**
 * p5 パッケージのディレクトリから、エディタへ渡す d.ts を集める。
 *
 * 並びは `addExtraLib` の順序に影響しない (TypeScript が参照を辿る) が、
 * 差分を読みやすくするため名前順に固定する。
 */
export function collectP5TypeFiles(packageDirectory: string): P5TypeFile[] {
  const typesDirectory = join(packageDirectory, "types");
  const files: P5TypeFile[] = [];

  for (const absolute of listTypeDeclarations(typesDirectory)) {
    const relativePath = relative(packageDirectory, absolute);
    const raw = readFileSync(absolute, "utf8");
    const stripped =
      relativePath === join("types", "global.d.ts")
        ? stripWindowInterfaceJsDoc(raw)
        : stripJsDoc(raw);
    files.push({
      filePath: extraLibPath(relativePath),
      // 残した説明文のリファレンスへのリンクを、ホバーで押せる形にする。
      content: linkP5References(stripped),
    });
  }

  return files.sort((a, b) => (a.filePath < b.filePath ? -1 : 1));
}

/** `.d.ts` を再帰的に集める。 */
function listTypeDeclarations(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...listTypeDeclarations(absolute));
      continue;
    }
    if (entry.name.endsWith(".d.ts")) found.push(absolute);
  }
  return found;
}

/**
 * `@p5stage/shared` が依存している p5 のディレクトリ。
 *
 * p5 の持ち主は shared (`P5_VERSION` の正本) なので、shared の位置から解決する。
 * p5 の `exports` は `package.json` を出さないため、エントリポイント (`dist/app.js`) から
 * 2 つ上がる。
 */
export function resolveP5PackageDirectory(): string {
  const fromWeb = createRequire(import.meta.url);
  const fromShared = createRequire(fromWeb.resolve("@p5stage/shared"));
  return dirname(dirname(fromShared.resolve("p5")));
}

/** `virtual:p5-types` を提供する。 */
export function p5Types(): Plugin {
  return {
    name: "p5stage:p5-types",
    resolveId(id) {
      if (id === "virtual:p5-reference") return "\0virtual:p5-reference";
      return id === P5_TYPES_MODULE_ID ? RESOLVED_MODULE_ID : null;
    },
    load(id) {
      if (id !== RESOLVED_MODULE_ID && id !== "\0virtual:p5-reference")
        return null;
      const packageDirectory = resolveP5PackageDirectory();
      const files = collectP5TypeFiles(packageDirectory);
      if (id === "\0virtual:p5-reference") {
        const global = files.find((file) => file.filePath === GLOBAL_TYPES);
        if (!global) throw new Error("p5 の global.d.ts が見つかりません");
        const rows = referenceIndex(
          global.content,
          collectSections(packageDirectory)
        );
        return `export default ${JSON.stringify(rows)};`;
      }
      return `export default ${JSON.stringify(files)};`;
    },
  };
}
