#!/usr/bin/env node
// 本体 (apps/web) のページで、使っている CSS のカスタムプロパティがそのページのどこかで
// 定義されているかを検査する (#956)。
//
// なぜ要るか: `var(--x)` の `--x` が定義されていないと、その宣言はまるごと無効になる
// (`padding: 3rem var(--x) 4rem` なら上下も含めて効かない)。CSS は何も言わずに読み飛ばすので、
// 見た目で気付くまで残る。cast のページは `SiteLayout` にしか定義の無い `--page-gutter` を
// `BaseLayout` の下で使っていて、余白が効いていなかった (#956)。カスタムプロパティは
// ファイルではなく DOM の親子で受け継がれるので、ファイルごとの検査 (stylelint) では
// 「そのページでは定義が届かない」ことを見分けられない。そこでページごとに見る。
//
// 判定: `apps/web/src/pages/` の `.astro` (ページ) ごとに、そこから辿れるファイル
// (相対パスの import・`export … from`・`import()`・CSS の `@import`・`import.meta.glob`) を
// 集める。集めたファイルの `.css` と `.astro` にある**フォールバックの無い** `var(--x)` のうち、
// 集めたファイルのどこにも `--x` の定義が無いものを挙げて、非 0 で終わる。
//
// 定義とみなすもの (どれも、集めたファイルのどこかにあればよい):
//
// - `--x:` の形 (CSS の宣言・テンプレートの `style` 属性・TS の文字列の中)
// - 文字列リテラルの `"--x"` (`style.setProperty("--x", …)` で JS から置くもの)
// - `@property --x`
//
// 防げる範囲: 定義が要素の祖先に当たっているかまでは見ない (同じページのどこかにあれば通す)。
// 文字列の `"--x"` は読むだけの `getPropertyValue("--x")` でも定義とみなす。TS の中の
// `var(--x)` は見ない。`?raw` などクエリ付きの import は、CSS として当てていないので辿らない。
// どれも見逃す側に倒していて、誤って落とす側には倒していない。
//
// 使い方: node scripts/check-css-vars.mjs [リポジトリのルート]
// (省略時はこのスクリプトの 1 つ上。テストは一時ディレクトリを渡す)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** 検査する置き場 (ルートからの相対パス)。 */
export const SRC = "apps/web/src";

/** 辿るファイルの拡張子。 */
const EXTENSIONS = [".astro", ".ts", ".tsx", ".js", ".mjs", ".css"];

/** 拡張子の無い import を解決するときに試す順。 */
const RESOLVE_SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".astro",
  ".css",
  "/index.ts",
  "/index.js",
];

/**
 * 注釈を同じ長さの空白に置き換える (行番号を保つため改行は残す)。
 * @param {string} source
 * @param {boolean} script `//` の行注釈も外すか (CSS には無い)
 */
export function stripComments(source, script) {
  const blank = (/** @type {string} */ m) => m.replace(/[^\n]/g, " ");
  let out = source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
  if (script) {
    // `https://` や `url(//…)`・文字列の `"//"` は注釈ではないので、直前の文字で除く
    out = out.replace(
      /(^|[^:(\\"'`\w/])(\/\/[^\n]*)/gm,
      (_m, before, comment) => before + blank(comment)
    );
  }
  return out;
}

/**
 * 1 つのファイルから、定義・フォールバックの無い使用・import の指定子を拾う。
 * @param {string} source ファイルの中身
 * @param {string} path ファイルのパス (拡張子で CSS かを見分ける)
 */
export function scanFile(source, path) {
  const isCss = path.endsWith(".css");
  const text = stripComments(source, !isCss);

  /** @type {Set<string>} */
  const definitions = new Set();
  for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) definitions.add(m[1]);
  for (const m of text.matchAll(/["'`](--[\w-]+)["'`]/g)) definitions.add(m[1]);
  for (const m of text.matchAll(/@property\s+(--[\w-]+)/g))
    definitions.add(m[1]);

  /** @type {{ name: string, line: number }[]} */
  const uses = [];
  if (isCss || path.endsWith(".astro")) {
    for (const m of text.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)) {
      if (m[2] === ",") continue;
      const line = text.slice(0, m.index).split("\n").length;
      uses.push({ name: m[1], line });
    }
  }

  /** @type {string[]} */
  const imports = [];
  /** @type {string[]} */
  const globs = [];
  if (isCss) {
    for (const m of text.matchAll(
      /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?/g
    ))
      imports.push(m[1]);
  } else {
    for (const m of text.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g
    ))
      imports.push(m[1]);
    for (const m of text.matchAll(
      /import\.meta\.glob\s*(?:<[^>]*>)?\(\s*["']([^"']+)["']/g
    ))
      globs.push(m[1]);
  }

  return { definitions, uses, imports, globs };
}

/**
 * 相対パスの import をファイルへ解決する。パッケージ・クエリ付き・見つからないものは null。
 * @param {string} from import を書いたファイル
 * @param {string} specifier
 */
export function resolveImport(from, specifier) {
  if (!specifier.startsWith(".")) return null;
  if (specifier.includes("?")) return null;
  const base = resolve(dirname(from), specifier);
  const candidates = RESOLVE_SUFFIXES.map((suffix) => base + suffix);
  // TS の ESM は `./x.js` と書いて `./x.ts` を指すことがある
  if (base.endsWith(".js")) candidates.push(base.slice(0, -3) + ".ts");
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * `import.meta.glob` の形 (ファイル名の部分にだけ `*` を 1 つ許す) に当たるファイル。
 * @param {string} from
 * @param {string} pattern
 */
export function resolveGlob(from, pattern) {
  if (!pattern.startsWith(".")) return [];
  const full = resolve(dirname(from), pattern);
  const dir = dirname(full);
  const name = full.slice(dir.length + 1);
  if (dir.includes("*") || !existsSync(dir)) return [];
  const [head = "", tail = ""] = name.split("*");
  return readdirSync(dir)
    .filter((entry) => entry.startsWith(head) && entry.endsWith(tail))
    .map((entry) => join(dir, entry))
    .filter((entry) => statSync(entry).isFile());
}

/** @param {string} dir */
function walk(dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (EXTENSIONS.some((ext) => entry.name.endsWith(ext))) out.push(path);
  }
  return out;
}

/**
 * 全ページを辿って、定義の届かない使用を集める。
 * @param {string} root リポジトリのルート
 * @returns {{ file: string, line: number, name: string, pages: string[] }[]}
 *   ルートからの相対パスで、ファイル・行・名前の順に並べたもの
 */
export function findUndefinedVars(root) {
  const src = join(root, SRC);
  /** @type {Map<string, ReturnType<typeof scanFile> & { edges: string[] }>} */
  const files = new Map();
  /** @param {string} path */
  const load = (path) => {
    const cached = files.get(path);
    if (cached) return cached;
    const scanned = scanFile(readFileSync(path, "utf8"), path);
    const edges = [
      ...scanned.imports.map((s) => resolveImport(path, s)),
      ...scanned.globs.flatMap((g) => resolveGlob(path, g)),
    ].filter((p) => p !== null);
    const entry = { ...scanned, edges };
    files.set(path, entry);
    return entry;
  };

  const pagesDir = join(src, "pages");
  const pages = existsSync(pagesDir)
    ? walk(pagesDir).filter((p) => p.endsWith(".astro"))
    : [];

  /** @type {Map<string, { file: string, line: number, name: string, pages: string[] }>} */
  const problems = new Map();
  for (const page of pages) {
    /** @type {Set<string>} */
    const reached = new Set();
    const stack = [page];
    while (stack.length > 0) {
      const path = /** @type {string} */ (stack.pop());
      if (reached.has(path)) continue;
      reached.add(path);
      stack.push(...load(path).edges);
    }
    /** @type {Set<string>} */
    const defined = new Set();
    for (const path of reached)
      for (const name of load(path).definitions) defined.add(name);
    for (const path of reached) {
      for (const use of load(path).uses) {
        if (defined.has(use.name)) continue;
        const file = relative(root, path).split(sep).join("/");
        const key = `${file}:${use.line}:${use.name}`;
        const problem = problems.get(key) ?? {
          file,
          line: use.line,
          name: use.name,
          pages: [],
        };
        problem.pages.push(relative(root, page).split(sep).join("/"));
        problems.set(key, problem);
      }
    }
  }

  return [...problems.values()]
    .map((p) => ({ ...p, pages: [...p.pages].sort() }))
    .sort(
      (a, b) =>
        a.file.localeCompare(b.file) ||
        a.line - b.line ||
        a.name.localeCompare(b.name)
    );
}

function main() {
  const root = resolve(
    process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..")
  );
  const problems = findUndefinedVars(root);
  if (problems.length === 0) {
    console.log(
      `OK: ${SRC} のページで、定義の届かないカスタムプロパティの使用は無い`
    );
    return;
  }
  for (const p of problems) {
    console.error(
      `NG: ${p.file}:${p.line} の var(${p.name}) は、定義の無いページで使われる`
    );
    for (const page of p.pages) console.error(`    ${page}`);
  }
  console.error(
    "定義を、使うページ全部が読むところ (全ページなら styles/tokens.css) へ置くか、" +
      "var() にフォールバックを書くこと"
  );
  process.exit(1);
}

// findUndefinedVars を import しても走らないよう、直接起動されたときだけ走る。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
