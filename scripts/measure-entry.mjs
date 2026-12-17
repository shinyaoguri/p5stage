#!/usr/bin/env node
// 入口のチャンクから静的な import で届く JS を、ファイルの数と gzip 後の大きさの和で出す (#995)。
//
// 共通部品やライブラリを足す前後で、ある画面が開くときに先に読み込む JS がどれだけ増えるかを
// 比べるためのもの (#402 の比較のものさし)。全体を並べる `npm run measure:bundle` とは見る範囲が違う。
//
//   npm run build
//   npm run measure:entry -- apps/web/src/pages/edit.astro         # ページの <script> から
//   npm run measure:entry -- edit.astro_astro_type_script_index_0_lang.js  # チャンク名から
//   npm run measure:entry -- --root ../other-checkout apps/web/src/pages/edit.astro
//
// 規則 (docs/development.md の「入口からの静的依存の大きさ」):
//
// - 数えるのはソースではなく、本体のビルド成果物 `apps/web/dist/client/_astro/` の `.js`。
//   ソースから辿ると、`.astro` の frontmatter (サーバーで動く) を数えるか、`monaco-editor/...` の
//   深いパスや `?worker` をどう辿るか、`@p5stage/shared` を含めるかで値が割れる。成果物なら
//   ブラウザに届く形 (frontmatter は抜け、npm パッケージと `@p5stage/shared` は使う分だけ) で一通りに決まる
// - `.astro` を渡すと、その `<script>` のチャンクを Astro のビルドの対応表 (`dist/server/` の
//   SSR の manifest) から引く。チャンク名は末尾のハッシュを省いてよい (measure-bundle.mjs の stableName)
// - 辿るのはチャンクの先頭の `import ... from "./x.js"`・`import "./x.js"`・`export ... from "./x.js"`。
//   `import()` (遅延読込)、`new Worker(...)` (Monaco の言語ワーカー)、CSS は辿らない
// - 届いたファイルを一度ずつ数え、ファイルごとに gzip (Node 標準の zlib、既定の圧縮率) した大きさを足す。
//   配信時の Cloudflare の圧縮 (brotli など) やキャッシュとは一致しないが、前後の比較には足りる

import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import ts from "typescript";

import { stableName, summarize } from "./measure-bundle.mjs";

/** 本体の Astro プロジェクト (リポジトリのルートからの相対パス)。 */
const WEB_DIR = "apps/web";
/** チャンクの置き場所 (Astro プロジェクトからの相対パス)。measure-bundle.mjs と同じ。 */
const CHUNK_DIR = "dist/client/_astro";
/** SSR の成果物 (ページの `<script>` とチャンクの対応表を含む)。 */
const SERVER_DIR = "dist/server";

/**
 * チャンクが静的に読み込む相手を、書かれた順に返す。
 * ES モジュールの静的な import と re-export はモジュールの最上位にしか書けないので、最上位の文だけを見る。
 * 文字列やコメントの中の `import` を拾わないよう、正規表現ではなく構文木で読む。
 * @param {string} code
 * @returns {string[]}
 */
export function staticImports(code) {
  const source = ts.createSourceFile(
    "chunk.js",
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS
  );
  /** @type {string[]} */
  const specifiers = [];
  for (const statement of source.statements) {
    if (
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }
  return specifiers;
}

/**
 * 入口のチャンクから静的な import を辿り、届いたチャンクを一度ずつ、見つけた順に返す。
 * 名前は `_astro/` からの相対パス。成果物のチャンクどうしは相対パスで読み合うので、
 * それ以外 (パッケージ名や URL) が出てきたら数え漏れになるため止める。
 * @param {string[]} entries 入口のチャンク (1 つのページが `<script>` を複数持つときは全部)
 * @param {(name: string) => string} read チャンクの中身を返す
 * @returns {string[]}
 */
export function collectStatic(entries, read) {
  const seen = new Set();
  const queue = [...entries];
  /** @type {string[]} */
  const order = [];
  while (queue.length > 0) {
    const name = /** @type {string} */ (queue.shift());
    if (seen.has(name)) continue;
    seen.add(name);
    order.push(name);
    for (const specifier of staticImports(read(name))) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        throw new Error(
          `${name} が相対パスでない ${specifier} を import している (成果物の中で辿れない)`
        );
      }
      queue.push(posix.normalize(posix.join(posix.dirname(name), specifier)));
    }
  }
  return order;
}

/**
 * 渡された `.astro` のパスを、Astro の対応表のキーの形 (`/src/pages/edit.astro`) にする。
 * リポジトリのルートから (`apps/web/src/...`) でも、本体から (`src/...`) でもよい。
 * @param {string} path
 * @returns {string}
 */
export function sourceKey(path) {
  const normalized = posix.normalize(path.replaceAll("\\", "/"));
  return `/${normalized.replace(/^(\.\/)?(apps\/web\/)?/, "")}`;
}

/**
 * SSR の成果物の本文から、`.astro` の `<script>` とチャンクの対応を集める。
 * Astro は manifest に `"/src/pages/edit.astro?astro&type=script&index=0&lang.ts":"_astro/edit.astro_….js"`
 * の形で書く。HTML に埋め込まれた小さなスクリプトも名前は載るが、そのファイルは `_astro/` に出ない
 * (見分けるのは resolveEntry)。
 * @param {string} text
 * @returns {Map<string, string[]>} キーは `sourceKey` の形、値は `<script>` の順のチャンク名
 */
export function scriptChunks(text) {
  /** @type {Map<string, Map<number, string>>} */
  const found = new Map();
  const pattern =
    /"(\/src\/[^"?]+\.astro)\?astro&type=script&index=(\d+)&lang\.\w+":"_astro\/([^"]+\.js)"/g;
  for (const [, source, index, chunk] of text.matchAll(pattern)) {
    const byIndex = found.get(source) ?? new Map();
    byIndex.set(Number(index), chunk);
    found.set(source, byIndex);
  }
  return new Map(
    [...found].map(([source, byIndex]) => [
      source,
      [...byIndex].sort(([a], [b]) => a - b).map(([, chunk]) => chunk),
    ])
  );
}

/**
 * チャンク名 (ハッシュ付きのままでも、落としたものでもよい) から、`_astro/` のファイルを 1 つ選ぶ。
 * ハッシュを落とした名前が複数に当たるとき (`index.astro_…` など) は、ハッシュ付きで渡してもらう。
 * @param {string[]} names `_astro/` のファイル名
 * @param {string} wanted
 * @returns {string}
 */
export function pickChunk(names, wanted) {
  if (names.includes(wanted)) return wanted;
  const matches = names.filter((name) => stableName(name) === wanted);
  if (matches.length === 1) return /** @type {string} */ (matches[0]);
  if (matches.length === 0) {
    throw new Error(`${wanted} に当たるチャンクが ${CHUNK_DIR} に無い`);
  }
  throw new Error(
    `${wanted} が ${matches.length} 個のチャンクに当たる。ハッシュ付きの名前で渡す: ${matches.join(", ")}`
  );
}

/** @param {number} bytes */
function kib(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

/**
 * ディレクトリの下の `.mjs` の本文をつなげる (manifest を探すため)。
 * @param {string} dir
 * @returns {string}
 */
function readServerBundle(dir) {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => readFileSync(join(dir, name), "utf8"))
    .join("\n");
}

/**
 * 引数の入口を、`_astro/` のチャンク名の並びにする。
 * `.astro` は対応表から `<script>` のチャンクを引く。対応表にあってもファイルが無いチャンクは、
 * Astro が HTML に埋め込んだ小さなスクリプト (import を持たない) なので、入口から外して知らせる。
 * @param {string} arg 引数のまま (`.astro` のパスか、チャンク名)
 * @param {string[]} names `_astro/` のファイル名
 * @param {() => Map<string, string[]>} scripts `scriptChunks` の結果 (`.astro` のときだけ読む)
 * @returns {{ entries: string[], inlined: string[] }}
 */
export function resolveEntry(arg, names, scripts) {
  if (!arg.endsWith(".astro")) {
    return { entries: [pickChunk(names, arg)], inlined: [] };
  }
  const key = sourceKey(arg);
  const chunks = scripts().get(key);
  if (chunks === undefined) {
    throw new Error(
      `${key} の <script> がビルドの対応表に無い (<script> を持たない部品か、パスの誤り)。` +
        `${CHUNK_DIR} のチャンク名で渡すこともできる`
    );
  }
  const entries = chunks.filter((chunk) => names.includes(chunk));
  const inlined = chunks.filter((chunk) => !names.includes(chunk));
  if (entries.length === 0) {
    throw new Error(
      `${key} の <script> は Astro が HTML に埋め込んでいて、読み込む JS のファイルが無い`
    );
  }
  return { entries, inlined };
}

function parseArgs(argv) {
  const args = { root: null, entries: /** @type {string[]} */ ([]) };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") args.root = argv[++i];
    else args.entries.push(arg);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.entries.length === 0) {
    console.error(
      "入口を渡す: npm run measure:entry -- apps/web/src/pages/edit.astro"
    );
    process.exit(1);
  }
  const root = resolve(
    args.root ?? resolve(dirname(fileURLToPath(import.meta.url)), "..")
  );
  const web = join(root, WEB_DIR);
  const dir = join(web, CHUNK_DIR);

  let names;
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".js"));
  } catch {
    console.error(
      `${WEB_DIR}/${CHUNK_DIR} を読めません。先に npm run build を走らせてください`
    );
    process.exit(1);
  }
  /** @type {Map<string, string[]> | null} */
  let table = null;
  const scripts = () =>
    (table ??= scriptChunks(readServerBundle(join(web, SERVER_DIR))));
  const read = (/** @type {string} */ name) =>
    readFileSync(join(dir, name), "utf8");

  for (const [i, arg] of args.entries.entries()) {
    let resolved;
    let files;
    try {
      resolved = resolveEntry(
        isAbsolute(arg) && arg.endsWith(".astro") ? relative(web, arg) : arg,
        names,
        scripts
      );
      files = collectStatic(resolved.entries, read);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
    const summary = summarize(
      files.map((name) => {
        const content = readFileSync(join(dir, name));
        return {
          name,
          raw: content.byteLength,
          gzip: gzipSync(content).byteLength,
        };
      })
    );
    if (i > 0) console.log("");
    console.log(`${arg} (入口: ${resolved.entries.join(", ")})`);
    if (resolved.inlined.length > 0) {
      console.log(
        `HTML に埋め込まれていて数えない: ${resolved.inlined.join(", ")}`
      );
    }
    console.log(`\n| チャンク | gzip | raw |`);
    console.log(`|---|---:|---:|`);
    for (const chunk of summary.chunks) {
      console.log(
        `| ${stableName(chunk.name)} | ${kib(chunk.gzip)} | ${kib(chunk.raw)} |`
      );
    }
    console.log(
      `| **合計 (${summary.chunks.length} 個)** | **${kib(summary.total.gzip)}** (${summary.total.gzip} B) | **${kib(summary.total.raw)}** |`
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
