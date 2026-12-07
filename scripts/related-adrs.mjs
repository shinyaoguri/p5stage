#!/usr/bin/env node
// 語を含む既存の ADR を並べる (#246 / ADR 0000 の追記)。
//
// ADR を足す・直すときに「関係する ADR」の節を書くための下調べ。触れる論点の語
// (閲覧数・公開範囲 など) を渡すと、その語を含む ADR を番号順に、題・状態・当たった行で
// 並べる。**拾い出しまで**で、矛盾しているかは判定しない (意味は機械で決められない)。
// 並んだ ADR の決定を読み、「矛盾しない / 覆す (理由)」を節に書くのは人の仕事。
//
// 使い方: node scripts/related-adrs.mjs [--root <リポジトリのルート>] <語>...
//         npm run adr:related -- 閲覧数 公開範囲
//
// - 大文字と小文字は区別しない
// - 1 つの ADR につき当たった行は MAX_LINES 行まで出し、残りは数だけ言う

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 1 つの ADR につき出す、当たった行の数。 */
const MAX_LINES = 5;
/** 当たった行を切り詰める長さ (文字)。 */
const MAX_WIDTH = 100;

/** ファイル名先頭の 4 桁の番号 (`NNNN-`)。 */
const NUMBERED = /^(\d{4})-.*\.md$/;

const USAGE =
  "使い方: node scripts/related-adrs.mjs [--root <リポジトリのルート>] <語>...";

/**
 * @param {string} text
 * @returns {string}
 */
function clip(text) {
  const trimmed = text.trim();
  return trimmed.length > MAX_WIDTH
    ? `${trimmed.slice(0, MAX_WIDTH)}…`
    : trimmed;
}

/**
 * 「## 状態」の次の、空でない最初の行。
 * @param {string[]} lines
 * @returns {string}
 */
function statusOf(lines) {
  const at = lines.findIndex((line) => line.trim() === "## 状態");
  if (at === -1) return "状態の節なし";
  const found = lines.slice(at + 1).find((line) => line.trim() !== "");
  return found === undefined || found.startsWith("#")
    ? "状態の節なし"
    : clip(found);
}

const args = process.argv.slice(2);
let root = join(dirname(fileURLToPath(import.meta.url)), "..");
const terms = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--root") {
    const value = args[++i];
    if (value === undefined) {
      console.error(USAGE);
      process.exit(2);
    }
    root = value;
  } else {
    terms.push(args[i]);
  }
}
if (terms.length === 0 || terms.some((term) => term.trim() === "")) {
  console.error(USAGE);
  process.exit(2);
}

const dir = join(resolve(root), "docs/decisions");
const adrs = readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isFile() && NUMBERED.test(e.name))
  .map((e) => e.name)
  .sort()
  .map((name) => {
    const lines = readFileSync(join(dir, name), "utf8").split(/\r?\n/);
    return { name, lines, status: statusOf(lines) };
  });

for (const [index, term] of terms.entries()) {
  if (index > 0) console.log("");
  const needle = term.toLowerCase();
  const hits = adrs
    .map((adr) => ({
      ...adr,
      matched: adr.lines
        .map((text, i) => ({ no: i + 1, text }))
        .filter(({ text }) => text.toLowerCase().includes(needle)),
    }))
    .filter((adr) => adr.matched.length > 0);

  if (hits.length === 0) {
    console.log(`「${term}」: 当たる ADR は無い`);
    continue;
  }
  console.log(`「${term}」: ${hits.length} 件`);
  for (const { name, lines, status, matched } of hits) {
    const title = clip((lines[0] ?? "").replace(/^#\s*/, ""));
    console.log(`  docs/decisions/${name}`);
    console.log(`    ${title}`);
    console.log(`    状態: ${status}`);
    for (const { no, text } of matched.slice(0, MAX_LINES)) {
      console.log(`    ${no}: ${clip(text)}`);
    }
    if (matched.length > MAX_LINES) {
      console.log(`    … ほか ${matched.length - MAX_LINES} 行`);
    }
  }
}
