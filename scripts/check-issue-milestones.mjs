#!/usr/bin/env node
// 未完了の Issue がどれかの Milestone に入っているかを検査する (#495 / ADR 0072)。
//
// 進める順番は Milestone が持つ (docs/roadmap.md は Milestone の並びとその理由だけを書く)。
// Milestone の無い Issue は「どこにも並んでいない」= 次に何をやるかを選ぶときに見落とされるので、
// 週次の freshness で拾う。PR の ci-gate には入れない: Issue の状態は PR の diff と関係なく変わる。
//
// 例外:
//   - `dependencies` ラベル … 依存の追随は順番を付けて進めるものではない
//   - `freshness` ラベル … この検査を回す週次 workflow が自分で起票する報告。順番を付けて進めるものではない
//   - `release-check` ラベル … 持ち主が昇格の前に見ること。Actions が開け閉めし、着手するものではない
//
// 使い方 (freshness.yml から):
//   GH_TOKEN=... node scripts/check-issue-milestones.mjs <owner/repo>
// テストは gh を呼ばずに `--issues-json <ファイル>` で `gh issue list --json` の形を渡す。

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Milestone を付けなくてよい Issue のラベル。 */
export const EXEMPT_LABELS = new Set([
  "dependencies",
  "freshness",
  "release-check",
]);

/** `gh issue list --json` で読む項目。 */
const FIELDS = "number,title,state,labels,milestone";

/**
 * Milestone の無い未完了の Issue を返す。
 * @param {{
 *   number: number,
 *   title?: string,
 *   state?: string,
 *   labels?: { name: string }[],
 *   milestone?: { title?: string } | null,
 * }[]} issues `gh issue list --json number,title,state,labels,milestone` の結果
 * @returns {{ number: number, title: string }[]}
 */
export function findUnplaced(issues) {
  return issues
    .filter((i) => (i.state ?? "OPEN").toUpperCase() === "OPEN")
    .filter((i) => !(i.labels ?? []).some((l) => EXEMPT_LABELS.has(l.name)))
    .filter((i) => !i.milestone)
    .map((i) => ({ number: i.number, title: i.title ?? "" }))
    .sort((a, b) => a.number - b.number);
}

/** 落ちたときの直し方。 */
const HOW_TO_FIX = `直し方:
  - 各 Issue にどれかの Milestone を付ける (gh issue edit <番号> --milestone "<名前>")。
    並びと各 Milestone の意味は docs/roadmap.md。まだ順番を決めない構想は「v2 以降」へ`;

function main() {
  const args = process.argv.slice(2);
  let issues;
  if (args[0] === "--issues-json") {
    issues = JSON.parse(readFileSync(args[1], "utf8"));
  } else {
    const [repo] = args;
    if (!repo) {
      console.error("使い方: check-issue-milestones.mjs <owner/repo>");
      process.exit(2);
    }
    issues = JSON.parse(
      execFileSync(
        "gh",
        [
          "issue",
          "list",
          "--repo",
          repo,
          "--state",
          "open",
          "--limit",
          "1000",
          "--json",
          FIELDS,
        ],
        { encoding: "utf8" }
      )
    );
  }
  const unplaced = findUnplaced(issues);
  if (unplaced.length === 0) {
    console.log("OK: 未完了の Issue はすべて Milestone に入っている");
    return;
  }
  console.error(
    `NG: Milestone の無い未完了の Issue が ${unplaced.length} 件ある`
  );
  for (const i of unplaced) console.error(`  #${i.number} ${i.title}`);
  console.error(HOW_TO_FIX);
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
