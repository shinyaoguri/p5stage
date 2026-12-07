#!/usr/bin/env node
// PR が Issue に紐づいているか (マージでこのリポジトリの Issue を閉じるか) を検査する
// (#372 / ADR 0054)。
//
// **GitHub が実際に作った紐づけ (closingIssuesReferences) を読む。** 本文を正規表現で
// 照合すると、コードスパンに入れた `Closes #N` や「Closes #N のように書く」という説明文まで
// 通してしまう。GitHub が閉じる対象として認識したものだけが、マージで Issue を閉じる。
// 他のリポジトリの Issue を閉じる紐づけ (Closes owner/repo#N) は数えない。
//
// 例外:
//   - `no-issue` ラベル … Issue を閉じない例外 PR (作成と同時に付ける)
//   - dependabot の PR … 依存の追随は Issue から始まらない
//
// 使い方 (CI の ci-gate から):
//   GH_TOKEN=... node scripts/check-pr-issue.mjs <PR 番号> <owner/repo>
// テストは gh を呼ばずに `--pr-json <ファイル>` で `gh pr view --json` の形を渡す。

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** 例外 PR に付けるラベル。 */
export const NO_ISSUE_LABEL = "no-issue";

/** `gh pr view --json` で読む項目。 */
const FIELDS = "closingIssuesReferences,labels,author";

/** dependabot の作者名 (REST の `dependabot[bot]` と、gh が返す `app/dependabot`)。 */
const DEPENDABOT = new Set(["dependabot[bot]", "app/dependabot"]);

/**
 * PR が Issue に紐づいているかを判定する。
 * @param {{
 *   closingIssuesReferences?: { number: number, repository?: { name?: string, owner?: { login?: string } } }[],
 *   labels?: { name: string }[],
 *   author?: { login?: string },
 * }} pr `gh pr view --json closingIssuesReferences,labels,author` の結果
 * @param {string} repo このリポジトリ (`owner/name`)
 * @returns {{ ok: boolean, reason: string }}
 */
export function judge(pr, repo) {
  if ((pr.labels ?? []).some((l) => l.name === NO_ISSUE_LABEL)) {
    return { ok: true, reason: `${NO_ISSUE_LABEL} ラベルによる例外 PR` };
  }
  if (DEPENDABOT.has(pr.author?.login ?? "")) {
    return { ok: true, reason: "dependabot の PR" };
  }
  const own = repo.toLowerCase();
  const issues = (pr.closingIssuesReferences ?? [])
    .filter((ref) => {
      const r = ref.repository;
      return `${r?.owner?.login}/${r?.name}`.toLowerCase() === own;
    })
    .map((ref) => `#${ref.number}`);
  if (issues.length > 0) {
    return { ok: true, reason: `閉じる Issue: ${issues.join(" ")}` };
  }
  return { ok: false, reason: "PR がこのリポジトリの Issue に紐づいていない" };
}

/** 落ちたときの直し方。 */
const HOW_TO_FIX = `直し方:
  - PR 本文に \`Closes #<Issue 番号>\` を書く (コードスパンに入れない)。対応する Issue が
    無ければ先に起票する — 変更は Issue から始める (CONTRIBUTING.md・ADR 0054)
  - Issue を閉じない例外 PR なら \`${NO_ISSUE_LABEL}\` ラベルを付ける (gh pr create --label ${NO_ISSUE_LABEL})
  直したら CI を再実行する (本文やラベルの変更では CI は走り直さない)。`;

function main() {
  const args = process.argv.slice(2);
  let pr;
  let repo;
  if (args[0] === "--pr-json") {
    pr = JSON.parse(readFileSync(args[1], "utf8"));
    repo = args[2];
  } else {
    const [number, target] = args;
    if (!number || !target) {
      console.error("使い方: check-pr-issue.mjs <PR 番号> <owner/repo>");
      process.exit(2);
    }
    repo = target;
    pr = JSON.parse(
      execFileSync(
        "gh",
        ["pr", "view", number, "--repo", repo, "--json", FIELDS],
        { encoding: "utf8" }
      )
    );
  }
  const { ok, reason } = judge(pr, repo);
  if (ok) {
    console.log(`OK: ${reason}`);
    return;
  }
  console.error(`NG: ${reason}\n${HOW_TO_FIX}`);
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
