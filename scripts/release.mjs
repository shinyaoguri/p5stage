#!/usr/bin/env node
// 版を決め、リリースノートを組む (#281 / ADR 0049)。.github/workflows/release.yml が呼ぶ。
//
// **リリースはリポジトリのファイルを 1 つも変えない。** 版はタグと GitHub Release だけで
// 表す。version の書き換えや CHANGELOG.md を main へ入れるには PR が要り、Actions の既定の
// トークンで作った PR では必須チェック (ci-gate) が走らない。そこを迂回する仕組みは
// リリースのたびに壊れる場所を増やす。
//
// したがって:
//   - 版は履歴から決める。起点は最新の `vX.Y.Z` タグ、終点は**本番に出た SHA**
//     (`deployed-sha` が「本体を本番へ実際に出した最後の run」から選ぶ。昇格の反映
//     (#1250 / ADR 1250) と、切り替える前の CI の両方を見る)
//   - 上げ幅は squash したコミットの題 (Conventional Commits) から機械的に決める。
//     0.x の間は `!` (破壊的変更) と `feat` で minor、`fix` と `perf` で patch。
//     どれも無ければ出さない (中身の無い版を作らない)。1.0 は人が決めて出す
//   - ノートは同じ題を「破壊的変更 / 新機能 / 修正 / 性能」に分けて並べる。題の末尾の
//     `(#N)` は Release の本文で PR へのリンクになる
//
// サブコマンド:
//   deployed-sha         本番に出た SHA を出す (gh で反映の run を読む)。無ければ終了コード 2
//   releases-now <run>   その run が急ぎ (`release:now`) の PR を本番へ出したか (true / false)
//   next-version <sha>   次の版を出す。出すものが無ければ終了コード 2
//   notes <sha>          Release の本文を出す。出すものが無ければ終了コード 2
//
// 引数:
//   --root <dir>         リポジトリのルート (省略時はこのスクリプトの 1 つ上。テストが差し替える)
//   --repo <owner/name>  compare のリンクと、run を読む先 (省略時は環境変数 GITHUB_REPOSITORY。
//                        無ければリンクを省く。deployed-sha と releases-now では必須)

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 出すものが無いときの終了コード。workflow はこれを「見送り」と読む。 */
const EXIT_SKIP = 2;

const TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/;
/** Conventional Commits の題の先頭。`!` は破壊的変更を示す記号。 */
const TITLE_PATTERN = /^(?<type>[a-z]+)(?:\([^)]*\))?(?<breaking>!)?: /;

/** ノートの節。並びがそのままノートの並びになる。 */
const SECTIONS = [
  { key: "breaking", heading: "破壊的変更" },
  { key: "feat", heading: "新機能" },
  { key: "fix", heading: "修正" },
  { key: "perf", heading: "性能" },
];

const USAGE = [
  "使い方: node scripts/release.mjs <next-version|notes> <sha> [--root <dir>] [--repo <owner/name>]",
  "        node scripts/release.mjs deployed-sha [--repo <owner/name>]",
  "        node scripts/release.mjs releases-now <run の ID> [--repo <owner/name>]",
].join("\n");

/**
 * 本番へ反映する workflow は PROMOTE_WORKFLOW だけ (#1250 / ADR 1250)。CI は、切り替える前の反映の
 * 記録を読むためと、検査の結果を読むために使う。
 */
export const CI_WORKFLOW = "ci.yml";
export const PROMOTE_WORKFLOW = "promote-production.yml";

/**
 * 本体 (apps/web) を本番へ出すジョブとステップの名前。deploy.yml の `name:` と揃える
 * (テストが突き合わせる)。
 *
 * **反映した SHA はジョブの名前に書く。** run の `head_sha` は「その run が起きたときの main の先端」で、
 * 時刻や人が起こした run では反映した SHA と一致しない。名前は main のワークフロー定義が決め、GitHub が
 * 記録するので、artifact や変数のように別の置き場を持たずに済む。
 */
export const deployJobName = (/** @type {string} */ sha) =>
  `deploy (cloudflare workers @ ${sha})`;
export const WEB_DEPLOY_STEP = "web (本体) をデプロイ";

/** reusable workflow のジョブは「呼び出し側のジョブ / 呼ばれた側のジョブ」の名前で記録される。 */
const DEPLOY_JOB_PATTERN =
  /^(?:[^/]+ \/ )?deploy \(cloudflare workers(?: @ (?<sha>[0-9a-f]{40}))?\)$/;

/** 反映の記録をさかのぼる範囲 (workflow ごとの run の数)。凍結が長いと反映の無い run が続く。 */
const RUN_PAGE = 100;
const RUN_PAGES = 3;

/**
 * GitHub の REST API の形のまま使う (`actions/runs` と `actions/runs/<id>/jobs`)。
 * @typedef {{ name: string, conclusion: string | null, completed_at?: string | null }} Step
 * @typedef {{ name: string, conclusion: string | null, steps?: Step[] }} Job
 * @typedef {{ id: number, path: string, event: string, head_branch: string, head_sha: string, updated_at: string, conclusion?: string | null }} Run
 * @typedef {{ sha: string, at: string }} Deployment 反映した SHA と、本体を出し終えた時刻
 */

/** @param {Run} run */
const workflowOf = (run) => run.path.split("@")[0].split("/").at(-1);

/**
 * 本番へ反映しうる run か。PR の CI (fork の `main` という名前の枝も含む) を数えない。
 * @param {Run} run
 */
function canDeploy(run) {
  if (run.head_branch !== "main") return false;
  const workflow = workflowOf(run);
  return (
    run.event === "push" &&
    (workflow === CI_WORKFLOW || workflow === PROMOTE_WORKFLOW)
  );
}

/**
 * その run が本体を本番へ実際に出していれば、最後に出した SHA と時刻 (#667)。
 *
 * **ジョブの成否だけでは決めない。** deploy ジョブは、Cloudflare の資格情報が無いときや、直前の
 * 確かめ直しで見送ったとき (凍結など) に、何も出さずに (以降のステップを skipped にして) success で
 * 終わる。ジョブの成功だけで選ぶと、本番で 1 度も動いていない SHA に版を打ち、「タグ = 本番にあった
 * 状態」(ADR 0049) が崩れる。本体を出すステップが success で終わったことまで見る。preview はその前の
 * ステップで出るので、本体のステップが通っていれば両方の Worker が出ている。
 *
 * ジョブの名前に SHA が無いのは #832 より前の CI の run で、そのときは head_sha がそのまま反映した SHA。
 * 昇格の反映では head_sha を代わりに使わない (昇格 PR のマージの SHA を取り違える)。
 *
 * @param {Run} run
 * @param {Job[]} jobs やり直し (attempt) も含めたジョブ
 * @returns {Deployment | null}
 */
export function deploymentOf(run, jobs) {
  if (!canDeploy(run)) return null;
  /** @type {Deployment | null} */
  let last = null;
  for (const job of jobs) {
    const match = DEPLOY_JOB_PATTERN.exec(job.name);
    if (!match || job.conclusion !== "success") continue;
    const step = job.steps?.find((s) => s.name === WEB_DEPLOY_STEP);
    if (step?.conclusion !== "success" || !step.completed_at) continue;
    const sha =
      match.groups?.sha ??
      (workflowOf(run) === CI_WORKFLOW ? run.head_sha : undefined);
    if (!sha) continue;
    if (last === null || step.completed_at > last.at) {
      last = { sha, at: step.completed_at };
    }
  }
  return last;
}

/**
 * 最後に本体を本番へ出した記録。どの run も出していなければ null。
 *
 * **run の並びではなく、本体を出し終えた時刻で選ぶ。** 反映する workflow が 2 つあり、古い run の
 * 再実行もあるので、run が作られた順は反映した順と一致しない。run の `updated_at` は中の反映より
 * 後なので、その新しい順に読み、見つけた時刻より前に終わった run からは読まない。
 *
 * @param {Run[]} runs 順序は問わない
 * @param {(run: Run) => Job[]} jobsOf ジョブを読む関数 (CLI は gh、テストは偽物)
 * @param {string} [before] この時刻より前の反映だけを見る (1 つ前の反映を探すとき)
 * @returns {Deployment | null}
 */
export function findDeployment(runs, jobsOf, before) {
  const sorted = runs
    .filter(canDeploy)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  /** @type {Deployment | null} */
  let last = null;
  for (const run of sorted) {
    if (last !== null && run.updated_at < last.at) break;
    const found = deploymentOf(run, jobsOf(run));
    if (found === null || (before !== undefined && found.at >= before)) {
      continue;
    }
    if (last === null || found.at > last.at) last = found;
  }
  return last;
}

/**
 * @param {string[]} args
 * @returns {string}
 */
export function ghOk(args) {
  const r = spawnSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`gh ${args.join(" ")} が失敗しました: ${r.stderr}`);
  }
  return r.stdout;
}

/**
 * 1 行 1 件の JSON (`gh api --jq '.x[]'` の出力) を配列にする。
 * @param {string} out
 */
export const jsonLines = (out) =>
  out
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const RUN_FIELDS =
  "{id, path, event, head_branch, head_sha, updated_at, conclusion}";

/**
 * run のジョブ。**やり直しの分もすべて読む** — 反映した後に run をやり直すと、最新の分だけでは
 * 前に反映した事実が見えなくなる。
 * @param {string} repo
 * @param {number | string} runId
 * @returns {Job[]}
 */
const allJobs = (repo, runId) =>
  jsonLines(
    ghOk([
      "api",
      "--paginate",
      `repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`,
      "--jq",
      ".jobs[] | {name, conclusion, steps: [.steps[]? | {name, conclusion, completed_at}]}",
    ])
  );

/**
 * 最後に本体を本番へ出した記録を GitHub から探す。新しい 100 本ずつに区切り、見つからなければさかのぼる。
 * @param {string} repo
 * @param {string} [before]
 * @returns {Deployment | null}
 */
export function deploymentFromGitHub(repo, before) {
  // CI の反映はどれも昇格より古いので、昇格の記録が無いときだけ読む。
  for (const workflow of [PROMOTE_WORKFLOW, CI_WORKFLOW]) {
    for (let page = 1; page <= RUN_PAGES; page++) {
      const runs = jsonLines(
        ghOk([
          "api",
          `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&per_page=${RUN_PAGE}&page=${page}`,
          "--jq",
          `.workflow_runs[] | ${RUN_FIELDS}`,
        ])
      );
      const found = findDeployment(
        runs,
        (run) => allJobs(repo, run.id),
        before
      );
      if (found !== null) return found;
      if (runs.length < RUN_PAGE) break;
    }
  }
  return null;
}

/**
 * 完了した run が、急ぎ (`release:now`) の PR を本番へ出したか。
 *
 * 見る PR は「1 つ前の反映より後で、その run が反映した SHA まで」に入った分。1 回の昇格には複数の
 * PR がまとめて出るので、先端の 1 本だけを見ると途中の PR の急ぎを落とす。反映していない run
 * (いまの CI・途中で落ちた昇格) では出さない — 出すと、まだ本番に無い PR の急ぎで前の SHA に版を打つ。
 *
 * @param {Run} run
 * @param {Job[]} jobs
 * @param {{ between: (sha: string, at: string) => string[], urgentShas: () => string[] }} read
 *   between: 1 つ前の反映より後から sha までのコミット。urgentShas: 急ぎの PR の merge コミット
 */
export function releasesNow(run, jobs, read) {
  if (run.conclusion !== "success") return false;
  const deployment = deploymentOf(run, jobs);
  if (deployment === null) return false;
  const urgent = read.urgentShas();
  if (urgent.length === 0) return false;
  const shas = new Set(read.between(deployment.sha, deployment.at));
  return urgent.some((sha) => shas.has(sha));
}

/**
 * @param {string} repo
 * @param {string} runId
 */
function releasesNowFromGitHub(repo, runId) {
  const [run] = jsonLines(
    ghOk(["api", `repos/${repo}/actions/runs/${runId}`, "--jq", RUN_FIELDS])
  );
  return releasesNow(run, allJobs(repo, runId), {
    between: (sha, at) => {
      const previous = deploymentFromGitHub(repo, at);
      if (previous === null) return [sha];
      return ghOk([
        "api",
        "--paginate",
        `repos/${repo}/compare/${previous.sha}...${sha}?per_page=100`,
        "--jq",
        ".commits[].sha",
      ])
        .split("\n")
        .filter(Boolean);
    },
    urgentShas: () =>
      ghOk([
        "pr",
        "list",
        "-R",
        repo,
        "--state",
        "merged",
        "--label",
        "release:now",
        "--limit",
        "100",
        "--json",
        "mergeCommit",
        "--jq",
        ".[].mergeCommit.oid // empty",
      ])
        .split("\n")
        .filter(Boolean),
  });
}

/**
 * @param {string} root
 * @param {string[]} args
 * @returns {{ status: number | null, stdout: string }}
 */
function git(root, args) {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout.trim() };
}

/**
 * @param {string} root
 * @param {string[]} args
 * @returns {string}
 */
function gitOk(root, args) {
  const r = git(root, args);
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} が失敗しました`);
  }
  return r.stdout;
}

/**
 * 題の分類。破壊的変更はそれだけに数える (feat! を新機能にも並べない)。
 * @param {string} title
 * @returns {string} "breaking" / "feat" / "fix" / "perf" / "other"
 */
export function classify(title) {
  const m = TITLE_PATTERN.exec(title);
  if (m?.groups?.breaking || title.includes("BREAKING CHANGE")) {
    return "breaking";
  }
  const type = m?.groups?.type;
  return type === "feat" || type === "fix" || type === "perf" ? type : "other";
}

/**
 * 次の版。出すものが無ければ null。
 * @param {[number, number, number]} current
 * @param {string[]} titles
 * @returns {[number, number, number] | null}
 */
export function bump(current, titles) {
  const kinds = new Set(titles.map(classify));
  const [major, minor, patch] = current;
  const larger = kinds.has("breaking") || kinds.has("feat");
  const smaller = kinds.has("fix") || kinds.has("perf");
  if (!larger && !smaller) return null;
  if (major === 0) {
    return larger ? [0, minor + 1, 0] : [0, minor, patch + 1];
  }
  if (kinds.has("breaking")) return [major + 1, 0, 0];
  if (kinds.has("feat")) return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

/**
 * 最新の版のタグ (semver で最大)。無ければ null。
 * @param {string} root
 */
function latestTag(root) {
  const tags = gitOk(root, ["tag", "--list", "v*"])
    .split("\n")
    .filter((t) => TAG_PATTERN.test(t));
  if (tags.length === 0) return null;
  const parse = (/** @type {string} */ t) =>
    /** @type {[number, number, number]} */ (
      TAG_PATTERN.exec(t)?.slice(1, 4).map(Number)
    );
  return tags.reduce((best, t) => {
    const [a, b] = [parse(t), parse(best)];
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i] ? t : best;
    }
    return best;
  });
}

/**
 * 前の版から `sha` までの題と、次の版。出すものが無ければ理由を返す。
 * @param {string} root
 * @param {string} sha
 */
function plan(root, sha) {
  if (git(root, ["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
    throw new Error(`${sha} はこのリポジトリのコミットではありません`);
  }
  const previous = latestTag(root);
  if (previous !== null) {
    // 本番が前の版より古い (巻き戻した) か、別の枝にある。版は前へしか進めない。
    if (
      git(root, ["merge-base", "--is-ancestor", previous, sha]).status !== 0
    ) {
      return {
        skip: `${sha} は ${previous} の後にないので出さない (本番を巻き戻した?)`,
      };
    }
  }
  const range = previous === null ? sha : `${previous}..${sha}`;
  const log = gitOk(root, ["log", "--first-parent", "--format=%s", range]);
  const titles = log === "" ? [] : log.split("\n");
  const current = /** @type {[number, number, number]} */ (
    previous === null
      ? [0, 0, 0]
      : TAG_PATTERN.exec(previous)?.slice(1, 4).map(Number)
  );
  const next = bump(current, titles);
  if (next === null) {
    return {
      skip: `${previous ?? "最初"} から ${titles.length} 件の変更に feat / fix / perf / 破壊的変更が無いので出さない`,
    };
  }
  return { previous, titles, version: `v${next.join(".")}` };
}

/**
 * Release の本文。
 * @param {{ previous: string | null, titles: string[], version: string, sha: string, repo: string | null }} input
 * @returns {string}
 */
export function notes({ previous, titles, version, sha, repo }) {
  const lines = [`本番に出た SHA: \`${sha}\``, ""];
  const grouped = new Map(SECTIONS.map(({ key }) => [key, []]));
  let others = 0;
  for (const title of titles) {
    const kind = classify(title);
    const bucket = grouped.get(kind);
    if (bucket === undefined) others++;
    else bucket.push(title);
  }
  for (const { key, heading } of SECTIONS) {
    const items = grouped.get(key) ?? [];
    if (items.length === 0) continue;
    lines.push(`## ${heading}`, "", ...items.map((t) => `- ${t}`), "");
  }
  const tail = [];
  if (others > 0) {
    tail.push(`ほか ${others} 件 (ドキュメント・CI・テスト・整理など)。`);
  }
  if (repo !== null) {
    tail.push(
      previous === null
        ? `最初の版。すべての変更: https://github.com/${repo}/commits/${version}`
        : `すべての変更: https://github.com/${repo}/compare/${previous}...${version}`
    );
  }
  if (tail.length > 0) lines.push(tail.join(""));
  return `${lines.join("\n").trimEnd()}\n`;
}

function main() {
  const args = process.argv.slice(2);
  let root = join(dirname(fileURLToPath(import.meta.url)), "..");
  let repo = process.env.GITHUB_REPOSITORY || null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--root") root = args[++i] ?? "";
    else if (args[i] === "--repo") repo = args[++i] ?? "";
    else rest.push(args[i]);
  }
  const [command, sha] = rest;
  if (command === "deployed-sha" || command === "releases-now") {
    if (!repo || (command === "releases-now" && !/^\d+$/.test(sha ?? ""))) {
      console.error(USAGE);
      process.exit(1);
    }
    if (command === "releases-now") {
      console.log(String(releasesNowFromGitHub(repo, sha)));
      return;
    }
    const deployed = deploymentFromGitHub(repo);
    if (deployed === null) {
      console.error(
        `直近の run (workflow ごとに ${RUN_PAGE * RUN_PAGES} 本) に、本体を本番へ出したものが無い`
      );
      process.exit(EXIT_SKIP);
    }
    console.log(deployed.sha);
    return;
  }
  if (
    (command !== "next-version" && command !== "notes") ||
    !sha ||
    !root ||
    repo === ""
  ) {
    console.error(USAGE);
    process.exit(1);
  }

  const result = plan(root, sha);
  if ("skip" in result) {
    console.error(result.skip);
    process.exit(EXIT_SKIP);
  }
  if (command === "next-version") {
    console.log(result.version);
  } else {
    process.stdout.write(notes({ ...result, sha, repo }));
  }
}

// テストが関数だけを読み込めるよう、直に走らせたときだけ動く。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
