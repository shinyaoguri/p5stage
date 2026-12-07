#!/usr/bin/env node
// 新しく足す ADR に「関係する ADR」の節があるかを検査する (#246 / ADR 0000 の追記)。
//
//   docs/decisions/NNNN-*.md のうち、番号が RELATED_SECTION_SINCE 以上のもの
//
// 行頭がちょうど `## 関係する ADR` の見出しが無ければ、ファイル名を出して非 0 で終わる。
// 既存の ADR (番号がそれより前) には遡って求めない。
//
// なぜ要るか: 並行して ADR が増える中で、書いた時点で無かった決定と後から食い違う
// (ADR 0037 の決定 5 が、先に入っていた ADR 0033 の決定 6 と食い違った — #205)。
// 突き合わせたかどうかは節の有無でしか機械に見えない。中身 (矛盾しないか・覆すか) は
// 書いた人と読む人が見る。探すのは `npm run adr:related -- <語>...`。
//
// 使い方: node scripts/check-adr-format.mjs [リポジトリのルート]
// (省略時はこのスクリプトの 1 つ上。テストは一時ディレクトリを渡す)

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 節を求める最初の ADR の番号。これより前の ADR は節が無くてよい。 */
const RELATED_SECTION_SINCE = 49;

/** 求める見出し (行全体。前後の空白は無視する)。 */
const HEADING = "## 関係する ADR";

/** ファイル名先頭の 4 桁の番号 (`NNNN-`)。 */
const NUMBERED = /^(\d{4})-.*\.md$/;

const root = resolve(
  process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..")
);
const dir = join(root, "docs/decisions");

const targets = readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => e.name)
  .filter((name) => {
    const m = NUMBERED.exec(name);
    return m !== null && Number(m[1]) >= RELATED_SECTION_SINCE;
  })
  .sort();

const missing = targets.filter((name) => {
  const lines = readFileSync(join(dir, name), "utf8").split(/\r?\n/);
  return !lines.some((line) => line.trim() === HEADING);
});

if (missing.length > 0) {
  for (const name of missing) {
    console.error(`NG: docs/decisions/${name} に「${HEADING}」の節が無い`);
  }
  console.error(
    "同じ論点に触れる既存の ADR を `npm run adr:related -- <語>...` で探し、" +
      "決定ごとに「矛盾しない / 覆す (理由)」を書くこと (書き方は ADR 0000 の追記)"
  );
  process.exit(1);
}

console.log(
  `OK: ADR ${String(RELATED_SECTION_SINCE).padStart(4, "0")} 以降の ${targets.length} 件に「${HEADING}」の節がある`
);
