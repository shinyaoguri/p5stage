#!/usr/bin/env node
// 本番への昇格を確かめる (#1250 / ADR 1250)。**本番に出るのは、ここを通った SHA だけ。**
//
// 昇格 PR は `.github/promotions/<SHA>.json` を 1 つ足すだけの PR で、中身は
//   { "sha": 本番に出す SHA, "betaRun": その SHA を Beta に出した run, "checked": Beta で確かめたこと }
//
// サブコマンド:
//   pr <番号>  マージの前に、CI の ci-gate が見る。昇格のファイルに触れない PR は素通しする
//   merged     マージの後に、反映する SHA を決める → sha
//   confirm    反映の直前 (同時に 1 つの列の中) に確かめ直す。DEPLOY_SHA と一致しなければ落ちる
//
// 依存は node と gh だけにする (npm ci の前に動かす)。

import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { decide, fromGitHub, isFrozen } from "./deploy-plan.mjs";
import { ghOk, jsonLines } from "./release.mjs";

const OWNER = "shinyaoguri";
const DIRECTORY = ".github/promotions/";
const SHA_PATTERN = /^[0-9a-f]{40}$/;

export const BETA_WORKFLOW = "deploy-beta.yml";
/** Beta に出た記録に使うジョブとステップの名前。deploy-beta.yml の `name:` と揃える (テストが突き合わせる)。 */
export const betaJobName = (/** @type {string} */ sha) =>
  `beta deploy @ ${sha}`;
export const BETA_STEP = "本番の D1 の移行と、Beta の preview・web を反映";

/**
 * @typedef {{ name: string, steps: { name: string, conclusion: string | null }[] }} Job
 * @typedef {{ sha: string, betaRun: number, checked: string }} Promotion
 * @typedef {{ filename: string, status: string }} ChangedFile
 */

/**
 * 実際に出した記録を新しい順に探す。wanted があれば、その SHA を出したことがあるかを見る。
 *
 * run の成否では決めない。出したステップの成功だけを数え、SHA はジョブの名前から読む。どの環境の配信も
 * 1 つずつ並ぶので、run の順がそのまま出した順になる。
 *
 * @param {{ id: number }[]} runs
 * @param {(id: number) => Job[]} jobsOf
 * @param {(sha: string) => string} jobName
 * @param {string} stepName
 * @param {string} [wanted]
 * @returns {{ sha: string, run: number } | null}
 */
export function findDeployed(runs, jobsOf, jobName, stepName, wanted) {
  for (const { id } of runs) {
    for (const job of jobsOf(id)) {
      const sha = job.name.slice(-40);
      if (
        SHA_PATTERN.test(sha) &&
        job.name === jobName(sha) &&
        (wanted === undefined || sha === wanted) &&
        job.steps.some((s) => s.name === stepName && s.conclusion === "success")
      ) {
        return { sha, run: id };
      }
    }
  }
  return null;
}

/**
 * @param {string} repo
 * @param {string} workflow
 * @param {(sha: string) => string} jobName
 * @param {string} stepName
 * @returns {(wanted?: string) => { sha: string, run: number } | null}
 */
export function deployedOn(repo, workflow, jobName, stepName) {
  const runs = jsonLines(
    ghOk([
      "api",
      `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&per_page=100`,
      "--jq",
      ".workflow_runs[] | {id}",
    ])
  );
  const jobsOf = (/** @type {number} */ id) =>
    jsonLines(
      ghOk([
        "api",
        `repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=100`,
        "--jq",
        ".jobs[] | {name, steps: [.steps[]? | {name, conclusion}]}",
      ])
    );
  return (wanted) => findDeployed(runs, jobsOf, jobName, stepName, wanted);
}

/** 昇格のファイルだけを足したコミットか。Dev に新しい版として配らないために使う。 */
export const onlyPromotion = (/** @type {string[]} */ files) =>
  files.length > 0 && files.every((file) => file.startsWith(DIRECTORY));

/**
 * 昇格 PR のファイル。昇格に関わらない PR なら null。昇格にほかの変更が混ざっていれば投げる。
 * @param {ChangedFile[]} files
 */
export function promotionFile(files) {
  if (!files.some(({ filename }) => filename.startsWith(DIRECTORY)))
    return null;
  const [file] = files;
  if (files.length !== 1 || file?.status !== "added") {
    throw new Error(
      "昇格 PR では、昇格のファイルを 1 つ足すだけにしてください (ほかの変更や、前の記録の書き換えを混ぜない)"
    );
  }
  return file.filename;
}

/**
 * @param {string} filename
 * @param {string} text
 * @returns {Promotion}
 */
export function parsePromotion(filename, text) {
  const value = JSON.parse(text);
  const { sha, betaRun, checked } = value ?? {};
  if (
    typeof sha !== "string" ||
    !SHA_PATTERN.test(sha) ||
    filename !== `${DIRECTORY}${sha}.json` ||
    !Number.isSafeInteger(betaRun) ||
    betaRun <= 0 ||
    Object.keys(value).sort().join() !== "betaRun,checked,sha"
  ) {
    throw new Error("昇格のファイルの名前か中身が、決めた形になっていません");
  }
  if (typeof checked !== "string" || checked.trim() === "") {
    throw new Error("checked に、Beta で確かめたことを書いてください");
  }
  return value;
}

/**
 * 反映してよいか。だめなら理由を投げる (人が起こすので、何も出さずに緑で終わらせない)。
 *
 * @param {object} input
 * @param {{ base: string, autoMerge: boolean, mergedBy: string | null }} input.pr
 * @param {boolean} input.merged マージの後の確かめか
 * @param {Promotion} input.promotion
 * @param {{ sha: string, run: number } | null} input.onBeta いま Beta に出ている版と、出した run
 * @param {string | undefined} input.freeze
 * @param {Omit<Parameters<typeof decide>[0], "requested">} input.source
 * @returns {string} 本番に出す SHA
 */
export function approve({ pr, merged, promotion, onBeta, freeze, source }) {
  if (pr.base !== "main")
    throw new Error("昇格 PR の向き先が main ではありません");
  if (pr.autoMerge) {
    throw new Error(
      "昇格 PR に自動マージは使えません。外して、運営者がマージしてください"
    );
  }
  if (merged) {
    if (pr.mergedBy !== OWNER)
      throw new Error("運営者がマージした昇格 PR ではありません");
    // マージの前は止めない。凍結中に用意だけしておける。
    if (isFrozen(freeze))
      throw new Error("凍結中 (DEPLOY_FREEZE) なので反映しません");
  }
  if (onBeta?.sha !== promotion.sha || onBeta.run !== promotion.betaRun) {
    throw new Error(
      "昇格のファイルの SHA と run が、いま Beta に出ている版の記録と一致しません"
    );
  }
  const { go, reason } = decide({ ...source, requested: promotion.sha });
  if (!go) throw new Error(`本番に出しません: ${reason}`);
  return promotion.sha;
}

/**
 * 昇格 PR のタイトル。CI が形を確かめる (scripts/check-pr-title.sh)。GitHub の作成画面には渡せないので、
 * Beta の run の Summary に出して貼り付けてもらう。
 */
export const promotionTitle = (/** @type {string} */ sha) =>
  `chore(release): ${sha.slice(0, 7)} を本番へ昇格する`;

/**
 * 確かめ終えた運営者が昇格 PR を作るための、中身を埋めた GitHub の画面。
 * @param {string} repo
 * @param {string} sha
 * @param {number} betaRun
 */
export function promotionLink(repo, sha, betaRun) {
  const query = new URLSearchParams({
    filename: `${DIRECTORY}${sha}.json`,
    value: JSON.stringify({ sha, betaRun, checked: "" }, null, 2) + "\n",
  });
  return `https://github.com/${repo}/new/main?${query}`;
}

const api = (/** @type {string} */ path) => JSON.parse(ghOk(["api", path]));

/**
 * @param {string} repo
 * @param {number} number
 * @param {string | null} mergeSha マージの後なら、そのコミット
 * @returns {string | null} 昇格に関わらない PR なら null
 */
function check(repo, number, mergeSha) {
  const pr = api(`repos/${repo}/pulls/${number}`);
  const files = jsonLines(
    ghOk([
      "api",
      "--paginate",
      `repos/${repo}/pulls/${number}/files?per_page=100`,
      "--jq",
      ".[] | {filename, status}",
    ])
  );
  const filename = promotionFile(files);
  if (filename === null) return null;
  const { content } = api(
    `repos/${repo}/contents/${filename}?ref=${mergeSha ?? pr.head.sha}`
  );
  return approve({
    pr: {
      base: pr.base.ref,
      autoMerge: pr.auto_merge !== null,
      mergedBy: pr.merged_by?.login ?? null,
    },
    merged: mergeSha !== null,
    promotion: parsePromotion(
      filename,
      Buffer.from(content, "base64").toString("utf8")
    ),
    onBeta: deployedOn(repo, BETA_WORKFLOW, betaJobName, BETA_STEP)(),
    freeze: process.env.DEPLOY_FREEZE,
    source: fromGitHub(repo),
  });
}

function main() {
  const [command, argument] = process.argv.slice(2);
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY が要ります");

  if (command === "pr" && /^\d+$/.test(argument ?? "")) {
    const sha = check(repo, Number(argument), null);
    console.log(
      sha === null ? "昇格 PR ではない" : `OK: マージすると ${sha} が本番に出る`
    );
    return;
  }
  if (command !== "merged" && command !== "confirm") {
    throw new Error(
      "使い方: node scripts/promotion.mjs <pr <番号>|merged|confirm>"
    );
  }
  const commit = env.GITHUB_SHA ?? "";
  if (
    env.GITHUB_EVENT_NAME !== "push" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    // 再実行した人も見る。途中で落ちた反映を出し直せるのは運営者だけ。
    env.GITHUB_TRIGGERING_ACTOR !== OWNER ||
    !SHA_PATTERN.test(commit)
  ) {
    throw new Error(
      "運営者が main へマージした昇格 PR の run で実行してください"
    );
  }
  const pull = api(`repos/${repo}/commits/${commit}/pulls`).find(
    (/** @type {{ merge_commit_sha: string }} */ p) =>
      p.merge_commit_sha === commit
  );
  if (!pull) throw new Error("このコミットをマージした PR が見つかりません");
  const sha = check(repo, pull.number, commit);
  if (sha === null) throw new Error("昇格のファイルがありません");
  if (command === "confirm" && sha !== env.DEPLOY_SHA) {
    throw new Error(
      "反映しようとしている SHA が、昇格 PR の SHA と一致しません"
    );
  }
  console.log(`::notice::${sha} を本番へ反映する`);
  if (command === "merged")
    appendFileSync(env.GITHUB_OUTPUT ?? "", `sha=${sha}\n`);
}

// テストが関数だけを読み込めるよう、直に走らせたときだけ動く。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (e) {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
