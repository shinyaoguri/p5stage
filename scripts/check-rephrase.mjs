#!/usr/bin/env node
// 言い換え表の語 (`rephrase-terms.mjs`) が、新しい差分の追加行に戻ってきていないかを検出する (#412)。
//
// なぜ要るか: #375 と #413 で、和語へ言い換えすぎた語 (写し・口・墓石・正典 など) を直したが、
// 同じ癖はすぐ新しい ADR やコメントに戻ってきた (#375 の後の ADR 0054〜0064 にも残っていた)。
// 文書のルールでは止まらなかったので、差分から決定論的に見つける。
//
// 見るのは追加行だけ。既存の行は、触られたときに初めて注記が出る。語はどれも日本語なので、
// コードの識別子には当たらず、コメント・テスト名・UI 文言・文書が対象になる。
//
// **いまは警告だけ** (終了コードは 0)。誤検出の多さを見てから required にするかを決める
// (`--strict` で、当たりがあれば非 0 にする)。
//
// 使い方:
//   node scripts/check-rephrase.mjs                 # origin/main との分岐点からの差分
//   node scripts/check-rephrase.mjs --base <rev>    # <rev> から HEAD までの差分
//   node scripts/check-rephrase.mjs --all           # 作業ツリー全体 (誤検出を測る・一覧を育てる)
// GitHub Actions の上では `::warning` の注記で出す (PR の差分の行に付く)。

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { TERMS } from "./rephrase-terms.mjs";

/** 見るファイル (git の pathspec)。 */
export const PATHSPECS = [
  "*.md",
  "*.ts",
  "*.mjs",
  "*.astro",
  "*.css",
  "*.sql",
  "*.yml",
  "*.sh",
];

/** 語の一覧そのものと、そのテストは語を含むのが当然なので見ない。 */
export const EXCLUDED = new Set([
  "scripts/rephrase-terms.mjs",
  "scripts/check-rephrase.mjs",
  "scripts/test/check-rephrase.test.ts",
]);

/**
 * @typedef {{ file: string, line: number, text: string }} AddedLine
 * @typedef {{ file: string, line: number, column: number, word: string, match: string, suggest: string }} Hit
 */

/**
 * `git diff -U0` の出力から、追加行とその新しい側の行番号を取り出す。
 * 消えたファイル (`+++ /dev/null`) の行は持たない。
 * @param {string} diff
 * @returns {AddedLine[]}
 */
export function parseAddedLines(diff) {
  /** @type {AddedLine[]} */
  const added = [];
  /** @type {string | null} */
  let file = null;
  let next = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("+++ ")) {
      const target = raw.slice(4);
      file = target.startsWith("b/") ? target.slice(2) : null;
      continue;
    }
    if (raw.startsWith("--- ") || raw.startsWith("diff --git ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk !== null) {
      next = Number(hunk[1]);
      continue;
    }
    if (file === null) continue;
    if (raw.startsWith("+")) {
      added.push({ file, line: next, text: raw.slice(1) });
      next += 1;
    } else if (raw.startsWith(" ")) {
      // -U0 では出ないが、文脈行を含む diff を渡されても行番号がずれないように。
      next += 1;
    }
  }
  return added;
}

/**
 * 1 行の中の言い換え表の語を探す。
 * @param {string} text
 * @param {readonly import("./rephrase-terms.mjs").RephraseTerm[]} [terms]
 * @returns {{ column: number, word: string, match: string, suggest: string }[]}
 */
export function findTerms(text, terms = TERMS) {
  const found = [];
  for (const term of terms) {
    // 一覧の正規表現は g 付きで共有されるので、lastIndex を持ち越さないようコピーを使う。
    const pattern = new RegExp(term.pattern.source, term.pattern.flags);
    for (const m of text.matchAll(pattern)) {
      found.push({
        column: (m.index ?? 0) + 1,
        word: term.word,
        match: m[0],
        suggest: term.suggest,
      });
    }
  }
  return found.sort((a, b) => a.column - b.column);
}

/**
 * 追加行のうち、見る対象のファイルにある当たりを返す。
 * @param {AddedLine[]} lines
 * @returns {Hit[]}
 */
export function findHits(lines) {
  /** @type {Hit[]} */
  const hits = [];
  for (const { file, line, text } of lines) {
    if (EXCLUDED.has(file)) continue;
    for (const found of findTerms(text)) hits.push({ file, line, ...found });
  }
  return hits;
}

/**
 * 当たりを 1 行に整形する。GitHub Actions では注記のコマンドにする。
 * @param {Hit} hit
 * @param {boolean} actions
 */
export function formatHit(hit, actions) {
  const message = `「${hit.match}」は言い換え表の語 (${hit.word})。→ ${hit.suggest}`;
  return actions
    ? `::warning file=${hit.file},line=${hit.line},col=${hit.column},title=言い換え表 (#412)::${message}`
    : `${hit.file}:${hit.line}:${hit.column} ${message}`;
}

/** @param {string[]} args */
function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** 作業ツリー全体を、追加行と同じ形にして返す。 */
function allLines() {
  // -I: 二進ファイルを除く。-n: 行番号。--untracked は付けない (コミットされうるものだけ)。
  const out = git(["grep", "-I", "-n", "-e", "", "--", ...PATHSPECS]);
  /** @type {AddedLine[]} */
  const lines = [];
  for (const raw of out.split("\n")) {
    const m = /^(.+?):(\d+):(.*)$/.exec(raw);
    if (m !== null) lines.push({ file: m[1], line: Number(m[2]), text: m[3] });
  }
  return lines;
}

/** @param {string} base */
function addedSince(base) {
  return parseAddedLines(
    git([
      "diff",
      "-U0",
      "--no-color",
      "--no-ext-diff",
      "--diff-filter=AMR",
      base,
      "HEAD",
      "--",
      ...PATHSPECS,
    ])
  );
}

function main() {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const all = args.includes("--all");
  const baseIndex = args.indexOf("--base");
  const base =
    baseIndex >= 0
      ? args[baseIndex + 1]
      : git(["merge-base", "origin/main", "HEAD"]).trim();
  if (base === undefined || base === "") {
    console.error("--base の後にリビジョンを渡すこと");
    process.exit(2);
  }

  const hits = findHits(all ? allLines() : addedSince(base));
  const actions = process.env.GITHUB_ACTIONS === "true";
  for (const hit of hits) console.log(formatHit(hit, actions));

  const scope = all ? "作業ツリー全体" : `${base.slice(0, 12)} からの追加行`;
  if (hits.length === 0) {
    console.log(`OK: ${scope}に言い換え表の語は無い`);
    return;
  }
  console.log(
    `${hits.length} 件: ${scope}に言い換え表の語がある (一覧は scripts/rephrase-terms.mjs。` +
      "正しい用法なら一覧の例外に足す)"
  );
  if (strict) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
