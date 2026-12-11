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
//     (`deployed-sha` が「本体を本番へ実際に出した最後の CI run」から選ぶ)
//   - 上げ幅は squash したコミットの題 (Conventional Commits) から機械的に決める。
//     0.x の間は `!` (破壊的変更) と `feat` で minor、`fix` と `perf` で patch。
//     どれも無ければ出さない (中身の無い版を作らない)。1.0 は人が決めて出す
//   - ノートは同じ題を「破壊的変更 / 新機能 / 修正 / 性能」に分けて並べる。題の末尾の
//     `(#N)` は Release の本文で PR へのリンクになる
//
// サブコマンド:
//   deployed-sha         本番に出た SHA を出す (gh で main の CI を読む)。無ければ終了コード 2
//   next-version <sha>   次の版を出す。出すものが無ければ終了コード 2
//   notes <sha>          Release の本文を出す。出すものが無ければ終了コード 2
//
// 引数:
//   --root <dir>         リポジトリのルート (省略時はこのスクリプトの 1 つ上。テストが差し替える)
//   --repo <owner/name>  compare のリンクと、deployed-sha が CI を読む先 (省略時は環境変数
//                        GITHUB_REPOSITORY。無ければリンクを省く。deployed-sha では必須)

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
].join("\n");

/**
 * CI / Deploy の deploy ジョブと、本体 (apps/web) を本番へ出すステップの名前。
 * ci.yml の `name:` と揃える (テストが両方を突き合わせる)。
 */
export const DEPLOY_JOB = "deploy (cloudflare workers)";
export const WEB_DEPLOY_STEP = "web (本体) をデプロイ";

/** main の CI を新しい順にさかのぼる本数。 */
const RUN_LIMIT = 30;

/**
 * @typedef {{ name: string, conclusion: string }} CiStep
 * @typedef {{ name: string, conclusion: string, steps?: CiStep[] }} CiJob
 * @typedef {{ headSha?: string, jobs?: CiJob[] }} CiRun
 */

/**
 * その CI の run が本体を本番へ実際に出していれば、その SHA (#667)。
 *
 * **ジョブの成否だけでは決めない。** deploy ジョブは Cloudflare の資格情報が無いとき、
 * 何も出さずに (以降のステップを skipped にして) success で終わる。ジョブの成功だけで選ぶと、
 * 本番で 1 度も動いていない SHA に版を打ち、「タグ = 本番にあった状態」(ADR 0049) が崩れる。
 * 本体を出すステップが success で終わったことまで見る。preview はその前のステップで出るので、
 * 本体のステップが通っていれば両方の Worker が出ている。
 *
 * @param {CiRun} run `gh run view --json headSha,jobs` の結果
 * @returns {string | null}
 */
export function deployedSha(run) {
  const job = run.jobs?.find(
    (j) => j.name === DEPLOY_JOB && j.conclusion === "success"
  );
  const step = job?.steps?.find((s) => s.name === WEB_DEPLOY_STEP);
  return step?.conclusion === "success" && run.headSha ? run.headSha : null;
}

/**
 * 新しい順に並んだ run から、本体を本番へ実際に出した最初の run の SHA。見つけたら、それより
 * 古い run は読まない。どれも出していなければ null (版を出さない)。
 *
 * @param {string[]} runIds 新しい順
 * @param {(id: string) => CiRun} view run を読む関数 (CLI は gh、テストは偽物)
 * @returns {string | null}
 */
export function findDeployedSha(runIds, view) {
  for (const id of runIds) {
    const sha = deployedSha(view(id));
    if (sha !== null) return sha;
  }
  return null;
}

/**
 * @param {string[]} args
 * @returns {string}
 */
function ghOk(args) {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`gh ${args.join(" ")} が失敗しました: ${r.stderr}`);
  }
  return r.stdout;
}

/**
 * main への push の CI を gh で読み、本番に出た SHA を選ぶ。
 * @param {string} repo
 * @returns {string | null}
 */
function deployedShaFromGitHub(repo) {
  const ids = ghOk([
    "run",
    "list",
    "-R",
    repo,
    "--workflow",
    "ci.yml",
    "--branch",
    "main",
    "--event",
    "push",
    "--limit",
    String(RUN_LIMIT),
    "--json",
    "databaseId",
    "--jq",
    ".[].databaseId",
  ])
    .split("\n")
    .filter(Boolean);
  return findDeployedSha(ids, (id) =>
    JSON.parse(ghOk(["run", "view", "-R", repo, id, "--json", "headSha,jobs"]))
  );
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
  if (command === "deployed-sha") {
    if (!repo) {
      console.error(USAGE);
      process.exit(1);
    }
    const deployed = deployedShaFromGitHub(repo);
    if (deployed === null) {
      console.error(
        `main の直近 ${RUN_LIMIT} 本の CI に、本体を本番へ出した run が無い`
      );
      process.exit(EXIT_SKIP);
    }
    console.log(deployed);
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
