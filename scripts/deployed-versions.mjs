#!/usr/bin/env node
// 本番・Beta・Dev に今どの版が出ているかと、まだ出ていない変更を Markdown にする (#1280)。
// .github/workflows/deployed-versions.yml が呼び、出力で #1281 の本文を置き換える。
//
// 版は配信の run の記録から読む。各環境の /api/revision は、Cloudflare のボット対策が Actions からの
// 接続を止めるので使わない (#1207)。
//
// 依存は node・git・gh だけにする (npm ci をしない)。main の全履歴が要る。

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  BETA_STEP,
  BETA_WORKFLOW,
  betaJobName,
  deployedOn,
  onlyPromotion,
} from "./promotion.mjs";
import { deploymentFromGitHub, ghOk } from "./release.mjs";

/** Dev の配信の記録の名前。scripts/deploy-dev.ts は typescript が要るので写す (テストが突き合わせる)。 */
export const DEV = {
  workflow: "deploy-dev.yml",
  jobName: (/** @type {string} */ sha) => `dev deploy @ ${sha}`,
  step: "Dev の preview と web を配信",
};

/**
 * @typedef {{ sha: string, title: string }} Commit
 * @typedef {{ commit: Commit, at: string }} Version 出ている版と、出し終えた時刻
 * @typedef {{ production: Version, beta: Version, dev: Version }} Versions
 * @typedef {{ production: Commit[], beta: Commit[], dev: Commit[] }} Waiting
 *   その環境を待っている変更 (1 つ手前の環境には出ている。dev は main に入っただけのもの)。新しい順
 */

/** @param {string} at */
const jst = (at) =>
  new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));

/**
 * @param {string} repo
 * @param {Versions} versions
 * @param {Waiting} waiting
 * @param {string} now
 */
export function render(repo, versions, waiting, now) {
  const url = `https://github.com/${repo}`;
  const link = (/** @type {Commit} */ { sha }) =>
    `[\`${sha.slice(0, 7)}\`](${url}/commit/${sha})`;
  const row = (
    /** @type {string} */ name,
    /** @type {string} */ host,
    /** @type {Version} */ { commit, at }
  ) =>
    `| **${name}** ([${host}](https://${host})) | ${link(commit)} ${commit.title.replaceAll("|", "\\|")} | ${jst(at)} |`;
  const list = (
    /** @type {string} */ heading,
    /** @type {Commit[]} */ commits
  ) => [
    `## ${heading}: ${commits.length} 件`,
    "",
    ...(commits.length === 0
      ? ["なし"]
      : commits.map((commit) => `- ${link(commit)} ${commit.title}`)),
    "",
  ];
  return [
    "| 環境 | 出ている版 | 出た時刻 (日本時間) |",
    "| --- | --- | --- |",
    row("本番", "p5stage.org", versions.production),
    row("Beta", "beta.p5stage.org", versions.beta),
    row("Dev", "dev.p5stage.org", versions.dev),
    "",
    ...list("Beta まで出ていて、本番を待つ変更", waiting.production),
    ...list("Dev まで出ていて、Beta を待つ変更", waiting.beta),
    ...list("main に入り、Dev を待つ変更", waiting.dev),
    "---",
    "",
    `どの一覧にも無い変更は、本番まで出ています。${jst(now)} 時点の内容で、配信のたびに [自動で書き換わります](${url}/actions/workflows/deployed-versions.yml)。手で編集しないでください。作業の Issue ではないので、閉じません。`,
    "",
    "<sub>🤖 .github/workflows/deployed-versions.yml が更新 / Assisted by [Claude Code](https://claude.com/claude-code)</sub>",
    "",
  ].join("\n");
}

/** @param {string[]} args */
function git(args) {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

/** @param {string} line */
const toCommit = (line) => ({ sha: line.slice(0, 40), title: line.slice(41) });

/** to にあって from に無いコミット。昇格のファイルだけのものは、アプリが変わらないので除く。 */
const between = (/** @type {string} */ from, /** @type {string} */ to) =>
  git(["log", "--format=%H %s", `${from}..${to}`])
    .map(toCommit)
    .filter(
      ({ sha }) =>
        !onlyPromotion(
          git(["diff-tree", "--no-commit-id", "--name-only", "-r", sha])
        )
    );

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY が要ります");

  const version = (
    /** @type {string} */ name,
    /** @type {{ sha: string, at: string } | null} */ found
  ) => {
    // 分からないまま書くと誤った版が残る。落として、前の内容を保つ。
    if (found === null) throw new Error(`${name} に出した記録がありません`);
    const [line] = git(["log", "-1", "--format=%H %s", found.sha]);
    return { commit: toCommit(line ?? ""), at: found.at };
  };
  const onWorkers = (
    /** @type {string} */ workflow,
    /** @type {(sha: string) => string} */ jobName,
    /** @type {string} */ step
  ) => {
    const found = deployedOn(repo, workflow, jobName, step)();
    if (found === null) return null;
    const at = ghOk([
      "api",
      `repos/${repo}/actions/runs/${found.run}`,
      "--jq",
      ".updated_at",
    ]).trim();
    return { sha: found.sha, at };
  };

  const production = version("本番", deploymentFromGitHub(repo));
  const beta = version(
    "Beta",
    onWorkers(BETA_WORKFLOW, betaJobName, BETA_STEP)
  );
  const dev = version("Dev", onWorkers(DEV.workflow, DEV.jobName, DEV.step));
  process.stdout.write(
    render(
      repo,
      { production, beta, dev },
      {
        production: between(production.commit.sha, beta.commit.sha),
        beta: between(beta.commit.sha, dev.commit.sha),
        dev: between(dev.commit.sha, "origin/main"),
      },
      new Date().toISOString()
    )
  );
}

// テストが関数だけを読み込めるよう、直に走らせたときだけ動く。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
