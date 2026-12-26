// 反映する SHA の選び方。Dev・Beta・本番の 3 つの反映が同じ規則を使う (#832 / #1250)。
//
// 契機と承認はそれぞれのスクリプト (deploy-dev.ts・deploy-beta.ts・promotion.mjs) が持つ。ここが
// 決めるのは「検査を全部通った main の SHA か」「出ている版より前へ戻さないか」と、凍結の読み方だけ。

import {
  CI_WORKFLOW,
  deploymentFromGitHub,
  ghOk,
  jsonLines,
} from "./release.mjs";

/**
 * ci-gate のうち、必要な検査の合否を出すステップ。ci.yml の `name:` と揃える (テストが突き合わせる)。
 */
export const CI_GATE_JOB = "ci-gate";
export const CHECKS_STEP = "必要な検査がすべて成功したか確かめる";

/** main をさかのぼるページ数 (1 ページ 100 コミット)。 */
const HISTORY_PAGES = 10;

/** @typedef {{ go: boolean, sha?: string, reason: string }} Decision */

/**
 * 凍結しているか。**はっきりした「いいえ」以外は凍結とみなす。** 理由 (「2027-01-20 の授業」など) を
 * そのまま値に書けて、書き誤りで凍結が効かないことも無い。
 * @param {string | undefined} raw リポジトリ変数 DEPLOY_FREEZE
 */
export const isFrozen = (raw) =>
  !["", "false", "0", "no", "off"].includes((raw ?? "").trim().toLowerCase());

/**
 * 反映してよいかと、対象の SHA を決める。凍結は呼び出し側が先に見る。
 *
 * 対象は「必要な検査を全部通った main の SHA」のうち最も新しいもの。先端がまだ CI の途中や失敗なら、
 * 通っているものまでさかのぼる。**反映済みの SHA より前へは戻さない** — D1 のマイグレーションは前へしか
 * 進まないので、古いコードを出すと新しいスキーマと組み合わさる。
 *
 * @param {object} input
 * @param {string} [input.requested] 対象をこの SHA に限る。反映済みと同じ SHA の出し直しは、指定したときだけ通す
 * @param {() => string | null} input.deployed その環境へ最後に出した SHA
 * @param {(until: string | null) => string[] | null} input.history main の SHA を新しい順に、until まで
 *   (until を含む)。until が main に見つからなければ null
 * @param {(sha: string) => boolean} input.passed その SHA の CI が必要な検査を全部通ったか
 * @returns {Decision}
 */
export function decide({ requested, deployed, history, passed }) {
  const stop = (/** @type {string} */ reason) => ({ go: false, reason });
  const current = deployed();
  const shas = history(current);
  if (shas === null) {
    return stop(`反映済みの ${current} が main に見つからない`);
  }
  const newer =
    current === null ? shas : shas.slice(0, Math.max(shas.indexOf(current), 0));

  if (requested !== undefined) {
    if (requested !== current && !newer.includes(requested)) {
      return stop(
        `${requested} は反映済みの ${current} より新しい main の SHA ではない`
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
