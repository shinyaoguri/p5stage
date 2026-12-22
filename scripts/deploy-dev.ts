/**
 * CI を通った main を Dev へ配る (#1190 / ADR 1190)。呼ぶのは .github/workflows/deploy-dev.yml だけ。
 *
 *   plan     配る SHA と、D1 の移行 (運営者の承認) が要るかを決める → go, sha, migrate
 *   migrate  承認された SHA の移行だけを Dev の D1 に当てる
 *   confirm  配信の直前に、凍結と版の前後を確かめ直す → go
 *   deploy   接続先を照合し、preview → web の順に出す
 *   verify   配信中の版が対象の SHA になるまで待つ (期限あり)
 *
 * 本番の反映 (deploy-plan.mjs・deploy.yml) とは記録も資格情報も分ける。検査を通ったかの判定だけを共有する。
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parseServedRevision } from "../apps/web/src/lib/site/revision-check.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { decide, fromGitHub, isFrozen } from "./deploy-plan.mjs";
import {
  checkApproval,
  checkApprovalPolicy,
  github,
  runSteps,
  verifyCloudflare,
  wranglerRunner,
} from "./dev-infra.ts";
import {
  checkBuiltWeb,
  checkDeploymentBranch,
  checkRelease,
  parseConfig,
  readConfig,
  readEnvironments,
} from "./environments.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { ghOk, jsonLines } from "./release.mjs";

const REPO = "shinyaoguri/p5stage";
const MIGRATIONS = "apps/web/migrations";
const SELF = "scripts/deploy-dev.ts";

export const DEV_WORKFLOW = "deploy-dev.yml";
export const INFRA_WORKFLOW = "dev-infra.yml";
/** 記録に使うジョブとステップの名前。ワークフローの `name:` と揃える (テストが突き合わせる)。 */
export const migrateJobName = (sha: string) => `dev migrate @ ${sha}`;
export const deployJobName = (sha: string) => `dev deploy @ ${sha}`;
export const MIGRATE_STEP = "Dev の D1 に移行を適用";
export const DEPLOY_STEP = "Dev の preview と web を配信";
export const INFRA_STEP = "承認後に対象を再確認し、Dev だけに適用する";

export type Job = {
  name: string;
  steps: {
    name: string;
    conclusion: string | null;
    completed_at?: string | null;
  }[];
};
export type Run = {
  path: string;
  head_branch: string;
  head_sha: string;
  display_title: string;
  jobs: Job[];
};
type Mark = { sha: string; at: string };
export type DevState = { deployed: string | null; migrated: string | null };

/**
 * Dev に出ている web の版と、D1 に当てた移行の版を、run の記録から読む。
 *
 * ジョブの成否では決めない (見送った run も成功で終わる)。実際に出したステップの成功だけを数え、
 * 終わった時刻の最も新しいものを採る。対象の SHA はジョブの名前から読む — run の head_sha は
 * 起きたときの main の先端で、配った版とは限らない。
 */
export function readState(runs: Run[]): DevState {
  let deployed: Mark | null = null;
  let migrated: Mark | null = null;
  const later = (now: Mark | null, next: Mark) =>
    now === null || next.at > now.at ? next : now;
  for (const run of runs) {
    if (run.head_branch !== "main") continue;
    const file = run.path.split("@")[0]!.split("/").at(-1);
    for (const job of run.jobs) {
      const at = (name: string) =>
        job.steps.find((s) => s.name === name && s.conclusion === "success")
          ?.completed_at;
      if (file === INFRA_WORKFLOW && job.name === "apply") {
        const done = at(INFRA_STEP);
        if (!done) continue;
        const mark = { sha: run.head_sha, at: done };
        migrated = later(migrated, mark);
        if (run.display_title.startsWith("Dev bootstrap @ "))
          deployed = later(deployed, mark);
      } else if (file === DEV_WORKFLOW) {
        const [, kind, sha] =
          /^dev (migrate|deploy) @ ([0-9a-f]{40})$/.exec(job.name) ?? [];
        const done = at(kind === "migrate" ? MIGRATE_STEP : DEPLOY_STEP);
        if (!sha || !done) continue;
        if (kind === "migrate") migrated = later(migrated, { sha, at: done });
        else deployed = later(deployed, { sha, at: done });
      }
    }
  }
  return {
    deployed: deployed?.sha ?? null,
    migrated: migrated?.sha ?? null,
  };
}

type Source = {
  history: (until: string | null) => string[] | null;
  passed: (sha: string) => boolean;
};

/** 配る SHA を決める。requested は、決めた後の確かめ直し。 */
export function choose(
  freeze: string | undefined,
  state: DevState,
  source: Source,
  requested?: string
): { go: boolean; sha?: string; reason: string } {
  if (isFrozen(freeze))
    return { go: false, reason: "凍結中 (DEPLOY_FREEZE) なので配信しない" };
  if (state.deployed === null)
    throw Error("Dev へ出した記録が見つからず、版の前後を確かめられません");
  // 反映済みより新しく、必要な検査を全部通った main を選ぶ規則は本番と同じ。枠と DEPLOY_MODE は
  // 本番だけの設定なので、それらを見ない契機として呼ぶ (凍結は上で見た)。
  return decide({
    trigger: "emergency",
    mode: undefined,
    freeze: undefined,
    now: new Date(),
    requested,
    // source をまとめて渡さない。fromGitHub は本番の版を返す deployed も持ち、Dev の版を上書きする。
    deployed: () => state.deployed,
    history: source.history,
    passed: source.passed,
  });
}

type Git = (args: string[]) => { status: number | null; stdout: string };

/**
 * 対象に、まだ当てていない移行があるか。あればそのファイル。
 * 当てた版が分からない・読めないときは、承認を求める側に倒す。
 */
export function pendingMigrations(
  sha: string,
  migrated: string | null,
  git: Git
): { needed: boolean; files: string[] } {
  if (migrated === null) return { needed: true, files: [] };
  // 移行だけを先に当てた場合。D1 は対象より進んでいる。
  if (git(["merge-base", "--is-ancestor", sha, migrated]).status === 0)
    return { needed: false, files: [] };
  if (git(["merge-base", "--is-ancestor", migrated, sha]).status !== 0)
    return { needed: true, files: [] };
  const diff = git(["diff", "--name-only", migrated, sha, "--", MIGRATIONS]);
  if (diff.status !== 0) return { needed: true, files: [] };
  const files = diff.stdout.split("\n").filter(Boolean);
  return { needed: files.length > 0, files };
}

/**
 * Dev に出ている版からルートが変わったアプリ。配信ではルートを触らない (deployDev) ので、知らせるために使う。
 * 読めないときは、変わったものとして挙げる。
 */
export function changedRoutes(deployed: string, sha: string, git: Git) {
  return ["preview", "web"].filter((app) => {
    const file = `apps/${app}/wrangler.dev.jsonc`;
    const [before, after] = [deployed, sha].map((rev) => {
      const { status, stdout } = git(["show", `${rev}:${file}`]);
      return status === 0 ? parseConfig(file, stdout).routes : null;
    });
    return !before || !after || !isDeepStrictEqual(before, after);
  });
}

/**
 * preview → web の順に出す。**ルートは外して渡す** (#1205)。`routes` があると、wrangler は変更が無くても
 * ゾーンの全ルートを読みに行き、Worker の Editor だけのトークンでは止まる。無ければ既存のルートに触れない。
 */
export function deployDev(
  sha: string,
  run: (args: string[]) => void,
  root = "."
) {
  const targets = [
    "apps/preview/wrangler.dev.jsonc",
    "apps/web/dist/server/wrangler.json",
  ].map((path) => {
    const source = join(root, path);
    const config = parseConfig(source, readFileSync(source, "utf8"));
    // routes が空だと、指定の無い workers.dev は既定で開く。
    if (config.workers_dev !== false)
      throw Error(source + " に workers_dev: false が要ります");
    // main などの相対パスが変わらないよう、元の設定と同じ場所に置く。
    return {
      file: join(dirname(source), "wrangler.no-routes.json"),
      config: { ...config, routes: undefined },
    };
  });
  for (const { file, config } of targets) {
    writeFileSync(file, JSON.stringify(config));
    try {
      run(["deploy", "--config", file, "--message", sha]);
    } finally {
      rmSync(file, { force: true });
    }
  }
}

/** 配信中の版が対象になるまで待つ。反映が行き渡る前の古い応答と、一時的な失敗は待ち直す。 */
export async function waitForRevision(
  sha: string,
  read: () => Promise<unknown>,
  { tries = 24, waitMs = 5000 } = {}
) {
  let last = "応答なし";
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(waitMs);
    try {
      last = parseServedRevision(await read()) ?? "版を読めない応答";
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (last === sha) return;
  }
  throw Error(`Dev の版が ${sha} になりません (最後の応答: ${last})`);
}

const git: Git = (args) => {
  const r = spawnSync("git", args, { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout };
};

function stateFromGitHub(): DevState {
  const runs = [DEV_WORKFLOW, INFRA_WORKFLOW].flatMap((file) =>
    (
      jsonLines(
        ghOk([
          "api",
          `repos/${REPO}/actions/workflows/${file}/runs?branch=main&per_page=100`,
          "--jq",
          ".workflow_runs[] | {id, path, head_branch, head_sha, display_title}",
        ])
      ) as (Omit<Run, "jobs"> & { id: number })[]
    ).map((run) => ({ file, run }))
  );
  // run は新しい順。それぞれの workflow で、両方の記録が見つかるまでさかのぼる。
  const found: Run[] = [];
  for (const file of [DEV_WORKFLOW, INFRA_WORKFLOW]) {
    for (const { run } of runs.filter((r) => r.file === file)) {
      const jobs = jsonLines(
        ghOk([
          "api",
          `repos/${REPO}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
          "--jq",
          ".jobs[] | {name, steps: [.steps[]? | {name, conclusion, completed_at}]}",
        ])
      ) as Job[];
      found.push({ ...run, jobs });
      const seen = readState(found.filter((r) => r.path.includes(file)));
      if (seen.deployed !== null && seen.migrated !== null) break;
    }
  }
  return readState(found);
}

function output(values: Record<string, string>) {
  const text = Object.entries(values)
    .map(([k, v]) => `${k}=${v}\n`)
    .join("");
  process.stdout.write(text);
  appendFileSync(process.env.GITHUB_OUTPUT!, text);
}

function checkEnvironmentsOnGitHub() {
  for (const name of ["dev", "dev-infra"] as const) {
    const policy = github("environments/" + name);
    checkDeploymentBranch(
      name,
      policy,
      github(`environments/${name}/deployment-branch-policies`)
    );
    // 承認の設定が外れたまま、移行が素通りするのを防ぐ。
    if (name === "dev-infra") checkApprovalPolicy(policy);
  }
}

async function main() {
  const env = process.env;
  const command = process.argv[2];
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REPOSITORY !== REPO ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_RUN_ATTEMPT !== "1"
  )
    throw Error("main の Deploy Dev の、再実行でない run で実行してください");

  const source = fromGitHub(REPO) as Source;
  if (command === "plan") {
    const state = stateFromGitHub();
    const { go, sha, reason } = choose(env.DEPLOY_FREEZE, state, source);
    console.log("::notice::" + reason);
    if (!go || !sha) return output({ go: "false" });
    if (git(["cat-file", "-e", `${sha}:${SELF}`]).status !== 0) {
      console.log("::notice::対象がこの配信の仕組みより古いので見送る");
      return output({ go: "false" });
    }
    checkEnvironmentsOnGitHub();
    const { needed, files } = pendingMigrations(sha, state.migrated, git);
    const moved = changedRoutes(state.deployed!, sha, git);
    if (moved.length > 0)
      console.log(
        `::warning::${moved.join("・")} のルートが変わった。自動配信では反映しない (docs/operations.md)`
      );
    const url = "https://github.com/" + REPO;
    appendFileSync(
      env.GITHUB_STEP_SUMMARY!,
      [
        "## Dev へ配信",
        `対象: [\`${sha}\`](${url}/commit/${sha}) / [Dev の現行版との差分](${url}/compare/${state.deployed}...${sha})`,
        needed
          ? "**D1 の移行があるため、`dev-infra` の承認を待つ。** 承認すると移行と配信まで進む。"
          : "D1 の移行は無い。承認なしで配信する。",
        ...(needed && files.length === 0
          ? [
              "当てた移行の記録を確かめられなかった。移行の有無を差分で確認する。",
            ]
          : []),
        ...(moved.length > 0
          ? [
              `**${moved.join("・")} のルートが Dev の現行版から変わっている。** 自動配信では反映しないので、運営者が別に反映する。`,
            ]
          : []),
        files.map((f) => `- [\`${f}\`](${url}/blob/${sha}/${f})`).join("\n"),
        "",
      ].join("\n\n")
    );
    return output({ go: "true", sha, migrate: String(needed) });
  }

  const sha = env.SHA ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error("対象の SHA が不正です");
  if (command === "verify")
    return waitForRevision(sha, async () => {
      const r = await fetch("https://dev.p5stage.org/api/revision", {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw Error("HTTP " + r.status);
      return r.json();
    });

  if (git(["rev-parse", "HEAD"]).stdout.trim() !== sha)
    throw Error("取り出したコードが対象の SHA と一致しません");
  if (command === "confirm") {
    const { go, reason } = choose(
      env.DEPLOY_FREEZE,
      stateFromGitHub(),
      source,
      sha
    );
    console.log("::notice::" + reason);
    return output({ go: String(go) });
  }

  const configs = readEnvironments();
  const account = env.CLOUDFLARE_ACCOUNT_ID ?? "";
  const token = env.CLOUDFLARE_API_TOKEN ?? "";
  if (command === "migrate") {
    const { go, reason } = choose(
      env.DEPLOY_FREEZE,
      stateFromGitHub(),
      source,
      sha
    );
    if (!go) throw Error("移行を適用しません: " + reason);
    checkEnvironmentsOnGitHub();
    checkApproval(github(`actions/runs/${env.GITHUB_RUN_ID}/approvals`));
    checkRelease(configs, "dev-infra", env);
    await verifyCloudflare(
      "migrate",
      account,
      token,
      configs.dev.web.d1_databases[0]!.database_id
    );
    runSteps("migrate", sha, undefined, wranglerRunner(account, token));
  } else if (command === "deploy") {
    checkBuiltWeb(configs.dev.web, readConfig("web/dist/server/wrangler.json"));
    checkRelease(configs, "dev", env);
    if (!/^[a-f0-9]{32}$/.test(account) || !token.trim())
      throw Error("Dev の配信用の資格情報が dev に登録されていません");
    deployDev(sha, wranglerRunner(account, token));
  } else
    throw Error("使い方: deploy-dev.ts <plan|migrate|confirm|deploy|verify>");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
