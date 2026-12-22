#!/usr/bin/env node
// 本番へ反映してよいか、どの SHA を反映するかを決める (#832 / ADR 0147)。
//
// 反映の契機 (TRIGGER) は 3 つで、手順はどれも .github/workflows/deploy.yml を通る:
//   ci         main への push の CI (既定。マージのたびに反映する)
//   scheduled  日次の反映枠 (DEPLOY_MODE=scheduled のときだけ。scheduled-deploy.yml)
//   emergency  人が起こす緊急反映 (障害とセキュリティ対応だけ。scheduled-deploy.yml の手動起動)
//
// リポジトリ変数 (どちらも未設定なら今までどおり):
//   DEPLOY_MODE    未設定か immediate でマージのたびに反映、scheduled で日次の反映枠にまとめる
//   DEPLOY_FREEZE  何か入っていれば凍結。ci と scheduled を止め、emergency だけを通す
//
// サブコマンド (結果は GITHUB_OUTPUT に書く。無ければ標準出力だけ):
//   ci        main の push の CI から反映するか            → deploy=true|false
//   wait      次の反映枠が近ければ、開くまで待つ (deploy-clock.yml)
//   plan      反映する SHA を 1 つに決める                 → go=true|false, sha
//   confirm   反映の直前 (同時に 1 つの枠の中) に確かめ直す → go=true|false
//
// 環境変数: DEPLOY_MODE / DEPLOY_FREEZE / TRIGGER / SHA (plan では緊急反映の指定、confirm では決めた SHA) /
// GITHUB_REPOSITORY / GH_TOKEN (gh が使う)

import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  CI_WORKFLOW,
  deploymentFromGitHub,
  ghOk,
  jsonLines,
} from "./release.mjs";

/**
 * 反映枠。毎日 5〜6 時 (日本時間) = 20〜21 時 (UTC)。始まりを含み、終わりを含まない。
 * 日本時間に夏時間は無いので UTC の固定の時刻で足りる。
 */
export const WINDOW_START_UTC = 20;
export const WINDOW_END_UTC = 21;

/** 反映枠を待つ長さの上限。GitHub のジョブの上限 (6 時間) に余裕を残す。 */
export const MAX_WAIT_SECONDS = 5 * 60 * 60;
/** 枠が開く時刻ちょうどに起きると、時計のずれで枠の前と判定されうる。 */
const WAKE_MARGIN_SECONDS = 5;

/**
 * ci-gate のうち、反映の結果を含まない検査の合否を出すステップ。ci.yml の `name:` と揃える。
 * run の結論で見ると、検査は通ったのに反映だけ失敗した SHA を出し直せない。
 */
export const CI_GATE_JOB = "ci-gate";
export const CHECKS_STEP = "必要な検査がすべて成功したか確かめる";

const SHA_PATTERN = /^[0-9a-f]{40}$/;
/** main をさかのぼるページ数 (1 ページ 100 コミット)。 */
const HISTORY_PAGES = 10;

/**
 * @typedef {"ci" | "scheduled" | "emergency"} Trigger
 * @typedef {{ go: boolean, sha?: string, reason: string }} Decision
 */

const normalize = (/** @type {string | undefined} */ raw) =>
  (raw ?? "").trim().toLowerCase();

/**
 * 反映のしかた。**知らない値は scheduled とみなす。** 変数に何か入れた人は「マージのたび」から
 * 変えようとしている。書き誤りを immediate とみなすと授業やイベントの最中に反映され、取り返せない。
 * scheduled とみなす害は、反映が次の枠まで遅れることだけ。
 * @param {string | undefined} raw
 * @returns {{ mode: "immediate" | "scheduled", known: boolean }}
 */
export function deployMode(raw) {
  const value = normalize(raw);
  if (value === "" || value === "immediate") {
    return { mode: "immediate", known: true };
  }
  return { mode: "scheduled", known: value === "scheduled" };
}

/**
 * 凍結しているか。**はっきりした「いいえ」以外は凍結とみなす。** 理由 (「2027-01-20 の授業」など) を
 * そのまま値に書けて、書き誤りで凍結が効かないことも無い。
 * @param {string | undefined} raw
 */
export const isFrozen = (raw) =>
  !["", "false", "0", "no", "off"].includes(normalize(raw));

/**
 * 反映枠の中か。
 * @param {Date} now
 */
export function inWindow(now) {
  const hour = now.getUTCHours();
  return hour >= WINDOW_START_UTC && hour < WINDOW_END_UTC;
}

/**
 * 反映枠が開くまでの秒数。枠の中なら 0、遠すぎて待てないなら null。
 * @param {Date} now
 * @returns {number | null}
 */
export function secondsUntilWindow(now) {
  if (inWindow(now)) return 0;
  const start = new Date(now);
  start.setUTCHours(WINDOW_START_UTC, 0, 0, 0);
  if (start <= now) start.setUTCDate(start.getUTCDate() + 1);
  const seconds = Math.ceil((start.getTime() - now.getTime()) / 1000);
  return seconds <= MAX_WAIT_SECONDS ? seconds : null;
}

/**
 * main への push の CI から反映するか。
 * @param {{ mode: string | undefined, freeze: string | undefined }} vars
 * @returns {Decision}
 */
export function decideCi({ mode, freeze }) {
  if (isFrozen(freeze)) {
    return { go: false, reason: "凍結中 (DEPLOY_FREEZE) なので反映しない" };
  }
  if (deployMode(mode).mode !== "immediate") {
    return {
      go: false,
      reason: "DEPLOY_MODE が immediate でないので、反映は日次の枠に任せる",
    };
  }
  return { go: true, reason: "マージのたびに反映する" };
}

/**
 * ci 以外の契機で、反映してよいかと対象の SHA を決める。
 *
 * 対象は「必要な検査を全部通った main の SHA」のうち最も新しいもの。先端がまだ CI の途中や失敗なら、
 * 通っているものまでさかのぼる。**反映済みの SHA より前へは戻さない** — D1 のマイグレーションは前へしか
 * 進まないので、古いコードを出すと新しいスキーマと組み合わさる。
 *
 * @param {object} input
 * @param {Trigger} input.trigger
 * @param {string | undefined} input.mode DEPLOY_MODE
 * @param {string | undefined} input.freeze DEPLOY_FREEZE
 * @param {Date} input.now
 * @param {string} [input.requested] 対象をこの SHA に限る (緊急反映の指定・反映の直前の確かめ直し)
 * @param {() => string | null} input.deployed 最後に本番へ出した SHA
 * @param {(until: string | null) => string[] | null} input.history main の SHA を新しい順に、until まで
 *   (until を含む)。until が main に見つからなければ null
 * @param {(sha: string) => boolean} input.passed その SHA の CI が必要な検査を全部通ったか
 * @returns {Decision}
 */
export function decide({
  trigger,
  mode,
  freeze,
  now,
  requested,
  deployed,
  history,
  passed,
}) {
  const stop = (/** @type {string} */ reason) => ({ go: false, reason });

  if (trigger === "scheduled") {
    if (deployMode(mode).mode !== "scheduled") {
      return stop("DEPLOY_MODE が scheduled でないので、枠での反映はしない");
    }
    if (isFrozen(freeze)) {
      return stop("凍結中 (DEPLOY_FREEZE) なので反映しない");
    }
    if (!inWindow(now)) {
      return stop(
        `反映枠 (UTC ${WINDOW_START_UTC}〜${WINDOW_END_UTC} 時) の外 (${now.toISOString()}) なので見送る。次の枠を待つ`
      );
    }
  } else if (trigger !== "emergency") {
    throw new Error(`知らない契機: ${trigger}`);
  }

  const current = deployed();
  if (current === null && trigger === "scheduled") {
    // 反映済みより前へ戻さないことを確かめられない。
    return stop(
      "本番へ出した記録が見つからないので、自動では反映しない (緊急反映で 1 度出せば記録ができる)"
    );
  }
  const shas = history(current);
  if (shas === null) {
    return stop(`反映済みの ${current} が main に見つからない`);
  }
  const newer =
    current === null ? shas : shas.slice(0, Math.max(shas.indexOf(current), 0));

  if (requested !== undefined) {
    // 同じ SHA の出し直しは、人が起こしたときだけ通す (途中で落ちた反映の復旧・secret の手順)。
    const again = requested === current && trigger === "emergency";
    if (!again && !newer.includes(requested)) {
      return stop(
        requested === current
          ? `${requested} は反映済み`
          : `${requested} は反映済みの ${current} より新しい main の SHA ではない`
      );
    }
    return passed(requested)
      ? { go: true, sha: requested, reason: `${requested} を反映する` }
      : stop(`${requested} は必要な検査 (ci-gate) を通っていない`);
  }

  if (newer.length === 0) return stop(`反映済みの ${current} が main の最新`);
  const target = newer.find(passed);
  return target === undefined
    ? stop(`反映済みの ${current} より新しく、検査を全部通った SHA が無い`)
    : { go: true, sha: target, reason: `${target} を反映する` };
}

/**
 * ci-gate が必要な検査をすべて通したと記録しているか (反映の成否は問わない)。
 * @param {{ name: string, steps?: { name: string, conclusion: string | null }[] }[]} jobs
 */
export const checksPassed = (jobs) =>
  jobs.some(
    (job) =>
      job.name === CI_GATE_JOB &&
      job.steps?.some(
        (s) => s.name === CHECKS_STEP && s.conclusion === "success"
      )
  );

/** @param {string} repo */
export const fromGitHub = (repo) => ({
  deployed: () => deploymentFromGitHub(repo)?.sha ?? null,

  history: (/** @type {string | null} */ until) => {
    /** @type {string[]} */
    const shas = [];
    for (let page = 1; page <= HISTORY_PAGES; page++) {
      // main は squash だけで一直線 (ruleset の required_linear_history) なので、並びがそのまま順序になる
      const found = ghOk([
        "api",
        `repos/${repo}/commits?sha=main&per_page=100&page=${page}`,
        "--jq",
        ".[].sha",
      ])
        .split("\n")
        .filter(Boolean);
      shas.push(...found);
      if (until === null) return shas;
      const at = shas.indexOf(until);
      if (at >= 0) return shas.slice(0, at + 1);
      if (found.length === 0) break;
    }
    return null;
  },

  passed: (/** @type {string} */ sha) =>
    jsonLines(
      ghOk([
        "api",
        `repos/${repo}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&event=push&branch=main`,
        "--jq",
        ".workflow_runs[].id",
      ])
    ).some((id) =>
      // やり直しているときは最新の分で見る (まだ終わっていなければ通っていない)
      checksPassed(
        jsonLines(
          ghOk([
            "api",
            "--paginate",
            `repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`,
            "--jq",
            ".jobs[] | {name, steps: [.steps[]? | {name, conclusion}]}",
          ])
        )
      )
    ),
});

/** @param {Record<string, string>} values */
function output(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`);
  process.stdout.write(lines.join(""));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
  }
}

async function main() {
  const [command] = process.argv.slice(2);
  const { DEPLOY_MODE: mode, DEPLOY_FREEZE: freeze } = process.env;
  const trigger = /** @type {Trigger} */ (process.env.TRIGGER ?? "");
  const sha = (process.env.SHA ?? "").trim();

  if (!deployMode(mode).known) {
    console.log(
      `::warning::DEPLOY_MODE の値が immediate でも scheduled でもないので、scheduled とみなします`
    );
  }

  if (command === "ci") {
    const { go, reason } = decideCi({ mode, freeze });
    console.log(`::notice::${reason}`);
    output({ deploy: String(go) });
    return;
  }

  if (command === "wait") {
    const seconds = secondsUntilWindow(new Date());
    if (seconds === null) {
      console.log("反映枠まで遠いので待たない");
    } else if (deployMode(mode).mode !== "scheduled") {
      // 切り替える前に「枠に間に合う到着があるか」を確かめられるよう、待つはずだった長さを残す
      console.log(
        `DEPLOY_MODE が scheduled なら ${seconds} 秒待って反映枠に入る`
      );
    } else if (seconds > 0) {
      console.log(`反映枠が開くまで ${seconds} 秒待つ`);
      await sleep((seconds + WAKE_MARGIN_SECONDS) * 1000);
    }
    return;
  }

  if (command !== "plan" && command !== "confirm") {
    throw new Error(
      "使い方: node scripts/deploy-plan.mjs <ci|wait|plan|confirm>"
    );
  }
  if ((command === "confirm" || sha !== "") && !SHA_PATTERN.test(sha)) {
    throw new Error("SHA は 40 桁の 16 進で指定してください");
  }
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY が要ります");

  const decision =
    command === "confirm" && trigger === "ci"
      ? decideCi({ mode, freeze })
      : decide({
          trigger,
          mode,
          freeze,
          now: new Date(),
          requested: sha === "" ? undefined : sha,
          ...fromGitHub(repo),
        });
  console.log(`::notice::${decision.reason}`);
  // 人が起こした緊急反映が何も出さずに緑で終わると、出たと読み違える
  if (!decision.go && trigger === "emergency") {
    throw new Error(`緊急反映をしない: ${decision.reason}`);
  }
  output({
    go: String(decision.go),
    ...(decision.sha === undefined ? {} : { sha: decision.sha }),
  });
}

// テストが関数だけを読み込めるよう、直に走らせたときだけ動く。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
