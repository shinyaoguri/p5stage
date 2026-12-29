#!/usr/bin/env node
// 本番・Beta・Dev の進み具合を JSON にする (#1280 / ADR 1280)。.github/workflows/deployed-versions.yml が
// 呼び、`deployed-versions` ブランチへ置く。読むのは管理画面 (apps/web の /admin/deployments) と、
// 持ち主が見ることの Issue を開け閉めする scripts/release-checks.mjs。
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

/** 利用者に届くコード。ここに触れない変更は、題が feat や fix でも「そのほか」にする。 */
const PRODUCT = /^(apps|packages)\//;

/**
 * 1 つの変更。形は apps/web/src/lib/admin/deployments.ts の Change と揃える。
 *
 * @param {string} repo
 * @param {{ sha: string, title: string, files: string[] }} commit
 * @returns {{ kind: "feature" | "fix" | "other", title: string, number: number | null, url: string }}
 */
export function toChange(repo, { sha, title, files }) {
  const [, type = "", rest = title] =
    /^([a-z]+)(?:\([^)]*\))?!?: (.*)$/.exec(title) ?? [];
  const [, text = rest, pull] = /^(.*) \(#(\d+)\)$/.exec(rest) ?? [];
  const product = files.some((file) => PRODUCT.test(file));
  return {
    kind:
      product && type === "feat"
        ? "feature"
        : product && (type === "fix" || type === "perf")
          ? "fix"
          : "other",
    title: text,
    number: pull ? Number(pull) : null,
    url: `https://github.com/${repo}/${pull ? `pull/${pull}` : `commit/${sha}`}`,
  };
}

/** 機能の段階の表。 */
const STAGES = "apps/web/src/lib/release/stages.ts";

/**
 * stages.ts から、機能ごとの段階を読む (#1597)。TypeScript は読み込まず、行の形で読む。
 * 読めない行があれば、欠けた表を書かないよう投げる。
 *
 * @param {string} source
 * @returns {Record<string, string>}
 */
export function phasesIn(source) {
  const [, body] =
    /^const stages = \{\n([\s\S]*?)^\} as const/m.exec(source) ?? [];
  if (body === undefined) throw new Error(`${STAGES} の表が見つかりません`);
  return Object.fromEntries(
    body.split("\n").flatMap((line) => {
      if (/^\s*(\/\/.*)?$/.test(line)) return [];
      const [, feature, phase] =
        /^\s*(\w+): "(dev|beta|production)",$/.exec(line) ?? [];
      if (!feature || !phase)
        throw new Error(`${STAGES} を読めません: ${line}`);
      return [[feature, phase]];
    })
  );
}

/** @param {string[]} args */
function git(args) {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY が要ります");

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
    return { ...found, at };
  };
  const production = deploymentFromGitHub(repo);
  const beta = onWorkers(BETA_WORKFLOW, betaJobName, BETA_STEP);
  const dev = onWorkers(DEV.workflow, DEV.jobName, DEV.step);
  // 分からないまま書くと誤った図が残る。落として、前の内容を保つ。
  if (!production || !beta || !dev)
    throw new Error("配信の記録が見つからない環境があります");

  /** to にあって from に無い変更を古い順に。昇格のファイルだけのコミットは、アプリが変わらないので除く。 */
  const between = (/** @type {string} */ from, /** @type {string} */ to) =>
    git(["log", "--reverse", "--format=%H %s", `${from}..${to}`]).flatMap(
      (line) => {
        const sha = line.slice(0, 40);
        const files = git([
          "diff-tree",
          "--no-commit-id",
          "--name-only",
          "-r",
          sha,
        ]);
        return onlyPromotion(files)
          ? []
          : [toChange(repo, { sha, title: line.slice(41), files })];
      }
    );
  // 段階は版ごとに違うので、それぞれの環境に出ている版から読む。
  const phases = (/** @type {string} */ sha) =>
    phasesIn(git(["show", `${sha}:${STAGES}`]).join("\n"));
  console.log(
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        sha: { production: production.sha, beta: beta.sha, dev: dev.sha },
        betaRun: beta.run,
        deployedAt: { production: production.at, beta: beta.at, dev: dev.at },
        waiting: {
          production: between(production.sha, beta.sha),
          beta: between(beta.sha, dev.sha),
          dev: between(dev.sha, "origin/main"),
        },
        phases: {
          production: phases(production.sha),
          beta: phases(beta.sha),
          dev: phases(dev.sha),
        },
      },
      null,
      2
    )
  );
}

// テストが関数だけを読み込めるよう、直に走らせたときだけ動く。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
