#!/usr/bin/env node
// 連番で積むファイル (ADR と D1 マイグレーション) の番号の重なりを検査する。
//
//   docs/decisions/NNNN-*.md       ADR
//   apps/web/migrations/NNNN_*.sql D1 マイグレーション
//
// 同じディレクトリに同じ 4 桁の番号のファイルが 2 つ以上あれば、重なった番号と
// ファイル名を出して非 0 で終わる。番号はディレクトリごとに独立して数える
// (ADR 0014 とマイグレーション 0014 が並ぶのは正常)。先頭が `NNNN-` / `NNNN_` で
// 始まらないファイル (README など) は数えない。
//
// ADR の番号は、その決定を扱う Issue の番号にする (#1090。ADR 0000 の追記)。Issue の番号は重ならないので、
// ADR がここで落ちるのは、以前の連番で書いたときと、1 つの Issue から 2 本書いたとき。
//
// なぜ要るか: 並行する PR がそれぞれ「次の番号」を取ると、各 PR 単体では重ならず、
// マージして初めて重なる (#165 の作業中に #167 と ADR 0025・マイグレーション 0014 が
// 重なった)。D1 はマイグレーションを名前で記録するので、番号が重なっても両方適用されるが、
// 適用順が人の意図とずれる。ADR は「ADR NNNN」の参照が曖昧になる。
//
// 防げる範囲: PR の CI は `refs/pull/N/merge` (main と合わせた形) で走るので、
// 片方が先にマージされていれば、後の PR の CI がここで落ちる。main への push でも走る。
// 両方の PR が同時に開いていて、互いの CI が相手をマージする前に green になる場合は、
// 各 PR の検査時点では重なっていないのでここでは防げない。その場合は
// merge-recheck ワークフロー (`recheck-merged.sh`) が、main が進んだ時点で開いている PR を
// 新しい main と合わせてこの検査ごと回し直し、重なった PR の auto-merge を外す
// (#378 / #611 / ADR 0094)。それもすり抜けたときは、main への push の CI がここで落ちる
// (deploy も止まる) ので、後から番号を振り直す。
//
// 使い方: node scripts/check-numbering.mjs [リポジトリのルート]
// (省略時はこのスクリプトの 1 つ上。テストは一時ディレクトリを渡す)

import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 検査するディレクトリ (ルートからの相対パス)。 */
export const TARGETS = ["docs/decisions", "apps/web/migrations"];

/** ファイル名先頭の 4 桁の番号。`NNNN-` か `NNNN_` の形だけを番号とみなす。 */
export const NUMBERED = /^(\d{4})[-_]/;

/**
 * 同じ番号を持つファイルを集める。
 * @param {string[]} names ファイル名の一覧
 * @returns {Map<string, string[]>} 2 つ以上のファイルが重なった番号 → ファイル名
 */
export function findDuplicates(names) {
  /** @type {Map<string, string[]>} */
  const byNumber = new Map();
  for (const name of names) {
    const m = NUMBERED.exec(name);
    if (!m) continue;
    const n = m[1];
    byNumber.set(n, [...(byNumber.get(n) ?? []), name]);
  }
  return new Map([...byNumber].filter(([, files]) => files.length > 1));
}

function main() {
  const root = resolve(
    process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..")
  );
  let failed = false;

  for (const dir of TARGETS) {
    const names = readdirSync(join(root, dir), { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort();
    const dups = findDuplicates(names);
    if (dups.size === 0) {
      console.log(`OK: ${dir} の番号に重なりは無い`);
      continue;
    }
    failed = true;
    for (const [n, files] of dups) {
      console.error(`NG: ${dir} で番号 ${n} が重なっている`);
      for (const f of files) console.error(`    ${f}`);
    }
  }

  if (failed) {
    console.error(
      "ADR はその決定を扱う Issue の番号 (4 桁) に、マイグレーションは空いている番号に振り直し、" +
        "参照 (「ADR NNNN」など) も合わせて直すこと (ADR 0000 の追記)"
    );
    process.exit(1);
  }
}

// findDuplicates を import しても走らないよう、直接起動されたときだけ走る。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
