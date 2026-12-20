/** #1162 配信前の予行。GitHub への書き込みや Cloudflare の資格情報は使わない。 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const owner = "shinyaoguri";
const repo = owner + "/p5stage";
const url = "https://github.com/" + repo;
const shaPattern = /^[0-9a-f]{40}$/;
type Target = "beta" | "production";
export type Run = {
  id: number;
  event: string;
  path: string;
  head_branch: string;
  head_sha: string;
  run_attempt: number;
  actor: { login: string };
  created_at: string;
  updated_at: string;
  status: string;
  conclusion: string | null;
};

type Candidate = {
  mode: "rehearsal";
  sha: string;
  ciRun: number;
  betaRun: number;
};

function checkRun(run: Run, file: string, event: string, before: string) {
  if (
    !Number.isSafeInteger(run.id) ||
    run.id <= 0 ||
    run.path !== ".github/workflows/" + file ||
    run.head_branch !== "main" ||
    run.event !== event ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.run_attempt !== 1 ||
    !shaPattern.test(run.head_sha) ||
    !(
      Date.parse(run.created_at) <= Date.parse(run.updated_at) &&
      Date.parse(run.updated_at) < Date.parse(before)
    )
  )
    throw Error(file + " の完了済みの検証記録を確認できません");
}

export function chooseCandidate(
  target: Target,
  env: NodeJS.ProcessEnv,
  started: string,
  ci: Run,
  beta?: Run
): Candidate {
  const sha = env.GITHUB_SHA;
  const id = Number(env.GITHUB_RUN_ID);
  if (
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_ACTOR !== owner ||
    env.GITHUB_TRIGGERING_ACTOR !== owner ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    env.DEPLOY_FREEZE ||
    !sha ||
    !shaPattern.test(sha) ||
    !Number.isSafeInteger(id) ||
    id <= 0
  )
    throw Error("所有者が凍結されていない main で新しく起動してください");
  if (target === "production") {
    if (!beta || beta.actor.login !== owner)
      throw Error("運営者による Beta の予行が必要です");
    checkRun(beta, "promote-beta.yml", "workflow_dispatch", started);
  } else if (beta) throw Error("Beta の対象は起動時の main に限ります");
  checkRun(ci, "ci.yml", "push", beta?.created_at ?? started);
  if (ci.head_sha !== (beta?.head_sha ?? sha))
    throw Error("CI と候補が異なります");
  return {
    mode: "rehearsal",
    sha: ci.head_sha,
    ciRun: ci.id,
    betaRun: beta?.id ?? id,
  };
}

export function confirmCandidate(initial: Candidate, current: Candidate) {
  if (!isDeepStrictEqual(initial, current))
    throw Error("検証中に候補か根拠が変わりました。新しく起動してください");
}

// 本番切り替え前に合成した PR で拒否条件を検証する。戻り値を配信には使わない。
export function reviewPromotion(
  pr: {
    mergedBy: string;
    autoMerge: boolean;
    base: string;
    files: string[];
    content: string;
    mergeSha: string;
  },
  current: Candidate,
  frozen: boolean
) {
  if (
    frozen ||
    pr.mergedBy !== owner ||
    pr.autoMerge !== false ||
    pr.base !== "main" ||
    !shaPattern.test(pr.mergeSha) ||
    !isDeepStrictEqual(pr.files, [".github/promotion.json"]) ||
    pr.content !== JSON.stringify(current)
  )
    throw Error("運営者・変更範囲・検証記録のいずれかが昇格条件を満たしません");
  return current.sha;
}

export function describePR(c: Candidate) {
  return [
    "### 昇格 PR のプレビュー（予行専用）",
    "件名案　`chore(release): Beta 検証版 " +
      c.sha.slice(0, 12) +
      " を本番へ昇格`",
    "対象コミット [" + c.sha + "](" + url + "/commit/" + c.sha + ")",
    "[main CI](" +
      url +
      "/actions/runs/" +
      c.ciRun +
      ") ・ [Beta の予行](" +
      url +
      "/actions/runs/" +
      c.betaRun +
      ")",
    "変更するファイルは `.github/promotion.json` だけです。実際の Beta 利用確認、運営者のマージ、本番配信は行っていません。",
    "```json\n" + JSON.stringify(c) + "\n```",
  ].join("\n\n");
}

function api(path: string) {
  // main が先に進んだ場合も、比較 API の大きな差分をプロセス間で渡さない。
  const filter = path.startsWith("compare/")
    ? ["--jq", "{status: .status}"]
    : [];
  return JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        "repos/" + repo + "/" + path,
        ...filter,
      ],
      { encoding: "utf8" }
    )
  );
}

// success で絞ると最新の失敗を飛ばしてしまう。進行中、失敗、再実行はすべて拒否する。
export function selectCandidate(
  target: Target,
  env: NodeJS.ProcessEnv,
  request = api
) {
  function latest(file: string, query: string): Run {
    const run = request(
      "actions/workflows/" + file + "/runs?branch=main&per_page=1&" + query
    ).workflow_runs[0];
    if (!run) throw Error(file + " の実行記録がありません");
    return run;
  }

  const run = request("actions/runs/" + env.GITHUB_RUN_ID);
  if (
    run.path !== ".github/workflows/promote-" + target + ".yml" ||
    run.head_sha !== env.GITHUB_SHA
  )
    throw Error("起動したワークフローが異なります");
  const beta =
    target === "production"
      ? latest("promote-beta.yml", "event=workflow_dispatch")
      : undefined;
  const sha = beta?.head_sha ?? run.head_sha;
  if (!shaPattern.test(sha)) throw Error("候補の SHA が不正です");
  const ci = latest("ci.yml", "event=push&head_sha=" + sha);
  const candidate = chooseCandidate(target, env, run.created_at, ci, beta);
  if (
    !["ahead", "identical"].includes(
      request("compare/" + sha + "..." + run.head_sha + "?per_page=1").status
    )
  )
    throw Error("候補が main の履歴にありません");
  type Job = {
    name: string;
    conclusion: string;
    steps?: { name: string; conclusion: string }[];
  };
  const jobs = (id: number): Job[] =>
    request("actions/runs/" + id + "/jobs?filter=latest&per_page=100").jobs;
  if (
    !jobs(ci.id).some((j) => j.name === "ci-gate" && j.conclusion === "success")
  )
    throw Error("ci-gate の成功が必要です");
  if (
    beta &&
    !jobs(beta.id).some(
      (j) =>
        j.conclusion === "success" &&
        j.steps?.some(
          (s) => s.name === "Beta の予行を確定" && s.conclusion === "success"
        )
    )
  )
    throw Error("Beta の検査完了を確認できません");
  return candidate;
}

function main() {
  const [target, phase] = process.argv.slice(2);
  const env = process.env;
  if (
    (target !== "beta" && target !== "production") ||
    (phase !== "select" && phase !== "finish") ||
    env.GITHUB_ACTIONS !== "true" ||
    !/^\d+$/.test(env.GITHUB_RUN_ID ?? "")
  )
    throw Error("予行ワークフローから実行してください");
  const candidate = selectCandidate(target, env);
  if (phase === "select") {
    appendFileSync(
      env.GITHUB_OUTPUT!,
      "sha=" + candidate.sha + "\ncandidate=" + JSON.stringify(candidate) + "\n"
    );
    return;
  }
  confirmCandidate(JSON.parse(env.INITIAL_CANDIDATE ?? ""), candidate);
  const checked = execFileSync(
    "git",
    ["-C", "candidate", "rev-parse", "HEAD"],
    { encoding: "utf8" }
  ).trim();
  if (checked !== candidate.sha)
    throw Error("検査したソースが候補と異なります");
  appendFileSync(
    env.GITHUB_STEP_SUMMARY!,
    [
      "## " + (target === "beta" ? "Beta" : "Production") + " の予行完了",
      "配信・PR 作成・タグ付けは行っていません。実環境の合格記録には使えません。",
      target === "beta"
        ? "候補 [" +
          candidate.sha +
          "](" +
          url +
          "/commit/" +
          candidate.sha +
          ") を固定しました。[main CI](" +
          url +
          "/actions/runs/" +
          candidate.ciRun +
          ")"
        : describePR(candidate),
      "",
    ].join("\n\n")
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
