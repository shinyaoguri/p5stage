/**
 * 運営者が選んだ版を Beta へ配る (#1249 / ADR 1249)。呼ぶのは .github/workflows/deploy-beta.yml だけ。
 *
 *   plan    配る SHA を決め、承認の判断に要るものを Summary に出す → sha, operation
 *   deploy  承認の後に確かめ直し、本番の D1 の移行 → preview → web の順に出す
 *
 * **Beta は本番と同じ D1 を使う (ADR 1214)。ここで当てる移行は、本番のデータベースへの適用になる。**
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  changedRoutes,
  deployJobName as devJobName,
  deployWorkers,
  DEPLOY_STEP as DEV_STEP,
  DEV_WORKFLOW,
  git,
  output,
  pendingMigrations,
  type Job,
  type Source,
} from "./deploy-dev.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { decide, fromGitHub, isFrozen } from "./deploy-plan.mjs";
import {
  checkApproval,
  checkApprovalPolicy,
  github,
  verifyCloudflare,
  wranglerRunner,
} from "./dev-infra.ts";
import {
  checkBuiltWeb,
  checkDeploymentBranch,
  checkRelease,
  readConfig,
  readEnvironments,
} from "./environments.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { ghOk, jsonLines } from "./release.mjs";

const OWNER = "shinyaoguri";
const REPO = OWNER + "/p5stage";
const SELF = "scripts/deploy-beta.ts";
const SHA = /^[0-9a-f]{40}$/;
const CONFIG = "apps/web/wrangler.beta.jsonc";
const DATABASE = "p5stage";

export const BETA_WORKFLOW = "deploy-beta.yml";
/** 記録に使うジョブとステップの名前。ワークフローの `name:` と揃える (テストが突き合わせる)。 */
export const deployJobName = (sha: string) => `beta deploy @ ${sha}`;
export const DEPLOY_STEP = "本番の D1 の移行と、Beta の preview・web を反映";

/** bootstrap は、Beta に出した記録がまだ無いとき。Worker とルートを作り、Client Secret を入れる。 */
export type Operation = "bootstrap" | "deploy";

/** 運営者が main で新しく起こした run だけを通す。承認とは別に、起動した人も確かめる。 */
export function checkRequest(env: NodeJS.ProcessEnv) {
  if (
    env.GITHUB_REPOSITORY !== REPO ||
    env.GITHUB_ACTOR !== OWNER ||
    env.GITHUB_TRIGGERING_ACTOR !== OWNER ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_RUN_ATTEMPT !== "1"
  )
    throw Error("運営者が main で新しく起動してください (再実行はできません)");
}

/**
 * 実際に出した記録を新しい順に探す。wanted があれば、その SHA を出したことがあるかを見る。
 *
 * run の成否では決めない。出したステップの成功だけを数え、SHA はジョブの名前から読む。どの環境の配信も
 * 1 つずつ並ぶので、run の順がそのまま出した順になる。
 */
export function findDeployed(
  runs: { id: number }[],
  jobsOf: (id: number) => Job[],
  jobName: (sha: string) => string,
  stepName: string,
  wanted?: string
): string | null {
  for (const { id } of runs)
    for (const job of jobsOf(id)) {
      const sha = job.name.slice(-40);
      if (
        SHA.test(sha) &&
        job.name === jobName(sha) &&
        (wanted === undefined || sha === wanted) &&
        job.steps.some((s) => s.name === stepName && s.conclusion === "success")
      )
        return sha;
    }
  return null;
}

/** 配る版を決める。出せないときは理由を投げる (人が起こすので、何も出さずに緑で終わらせない)。 */
export function choose(
  freeze: string | undefined,
  requested: string,
  onDev: (wanted?: string) => string | null,
  onBeta: string | null,
  source: Source
): { sha: string; operation: Operation } {
  if (isFrozen(freeze))
    throw Error("凍結中 (DEPLOY_FREEZE) なので Beta にも出さない");
  if (requested !== "" && !SHA.test(requested))
    throw Error("SHA は 40 桁の 16 進で指定してください");
  const sha = onDev(requested || undefined);
  if (sha === null)
    throw Error(
      (requested || "対象") + " は Dev に出た記録が無いので Beta に出さない"
    );
  // 検査と、古い版へ戻さない規則は本番と同じ。同じ版の出し直しは通す (途中で落ちた後や secret の入れ替え)。
  const { go, reason } = decide({
    trigger: "emergency",
    mode: undefined,
    freeze: undefined,
    now: new Date(),
    requested: sha,
    deployed: () => onBeta,
    history: source.history,
    passed: source.passed,
  });
  if (!go) throw Error("Beta に出さない: " + reason);
  return { sha, operation: onBeta === null ? "bootstrap" : "deploy" };
}

/**
 * 本番の D1 にまだ当てていない移行。本番の反映と Beta の反映のどちらでも当たるので、進んでいる方と比べる。
 * どちらの記録からも分からなければ null。承認する人に見せるためのもので、何を当てるかは wrangler が決める。
 */
export function unappliedMigrations(
  sha: string,
  bases: (string | null)[],
  runGit = git
): string[] | null {
  const found = bases
    .filter((base) => base !== null)
    .map((base) => pendingMigrations(sha, base, runGit))
    .filter(({ needed, files }) => !needed || files.length > 0)
    .map(({ files }) => files)
    .sort((a, b) => a.length - b.length);
  return found[0] ?? null;
}

type Runner = (args: string[]) => void;

/**
 * 移行 → preview → web の順に出す。前の段が落ちたら、後の段は出さない。
 *
 * 初回だけはルートを含む設定で Worker を作り、Client Secret を入れる。2 回目からはルートを外した設定で
 * 配り、登録済みの secret にも触れない。
 */
export function deployBeta(
  operation: Operation,
  sha: string,
  secretFile: string | undefined,
  run: Runner,
  root = "."
) {
  if ((operation === "bootstrap") !== (secretFile !== undefined))
    throw Error("Client Secret は初回の開設にだけ渡します");
  run([
    "d1",
    "migrations",
    "apply",
    DATABASE,
    "--config",
    join(root, CONFIG),
    "--remote",
  ]);
  if (secretFile === undefined) return deployWorkers("beta", sha, run, root);
  const deploy = (config: string, ...rest: string[]) =>
    run(["deploy", "--config", join(root, config), "--message", sha, ...rest]);
  deploy("apps/preview/wrangler.beta.jsonc");
  deploy("apps/web/dist/server/wrangler.json", "--secrets-file", secretFile);
}

/** 移行の前に D1 を巻き戻せる時点。読めなければ、移行を始めない。 */
export function readBookmark(json: string): string {
  const { bookmark } = JSON.parse(json) as { bookmark?: unknown };
  if (typeof bookmark !== "string" || !/^[0-9a-f-]{20,}$/.test(bookmark))
    throw Error("D1 を巻き戻せる時点を読めないので、移行を始めません");
  return bookmark;
}

/** wrangler の出力を読む。gh の資格情報は渡さない。 */
function readWrangler(account: string, token: string, args: string[]) {
  const { HOME, PATH } = process.env;
  return execFileSync("node_modules/.bin/wrangler", args, {
    encoding: "utf8",
    env: {
      HOME,
      PATH,
      CI: "true",
      CLOUDFLARE_ACCOUNT_ID: account,
      CLOUDFLARE_API_TOKEN: token,
      WRANGLER_SEND_METRICS: "false",
    },
  });
}

function deployedOn(
  file: string,
  jobName: (sha: string) => string,
  step: string
) {
  const runs = jsonLines(
    ghOk([
      "api",
      `repos/${REPO}/actions/workflows/${file}/runs?branch=main&per_page=100`,
      "--jq",
      ".workflow_runs[] | {id}",
    ])
  ) as { id: number }[];
  const jobsOf = (id: number) =>
    jsonLines(
      ghOk([
        "api",
        `repos/${REPO}/actions/runs/${id}/jobs?filter=all&per_page=100`,
        "--jq",
        ".jobs[] | {name, steps: [.steps[]? | {name, conclusion}]}",
      ])
    ) as Job[];
  return (wanted?: string) => findDeployed(runs, jobsOf, jobName, step, wanted);
}

function checkEnvironmentOnGitHub() {
  const policy = github("environments/beta");
  checkDeploymentBranch(
    "beta",
    policy,
    github("environments/beta/deployment-branch-policies")
  );
  // 承認の設定が外れたまま、本番の D1 への移行が素通りするのを防ぐ。
  checkApprovalPolicy(policy, "beta");
}

const summary = (lines: string[]) =>
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, [...lines, ""].join("\n\n"));

function writePlan(
  sha: string,
  operation: Operation,
  beta: string | null,
  production: string | null
) {
  const url = "https://github.com/" + REPO;
  const files = unappliedMigrations(sha, [production, beta]);
  const moved = beta === null ? [] : changedRoutes("beta", beta, sha, git);
  if (moved.length > 0)
    console.log(
      `::warning::${moved.join("・")} のルートが変わった。配信では反映しない (docs/operations.md)`
    );
  summary([
    operation === "bootstrap" ? "## Beta を開設" : "## Beta へ配信",
    `対象: [\`${sha}\`](${url}/commit/${sha})`,
    ...(beta === null
      ? []
      : [`[Beta の現行版との差分](${url}/compare/${beta}...${sha})`]),
    ...(production === null
      ? []
      : [`[本番の現行版との差分](${url}/compare/${production}...${sha})`]),
    files === null
      ? "**本番の D1 に当てた移行の記録を確かめられなかった。** 移行の有無を差分で確認する。"
      : files.length === 0
        ? "本番の D1 に新しく当たる移行は無い。"
        : "**承認すると、本番の D1 に次の移行が当たる。**",
    (files ?? [])
      .map((f) => `- [\`${f}\`](${url}/blob/${sha}/${f})`)
      .join("\n"),
    ...(moved.length > 0
      ? [
          `**${moved.join("・")} のルートが Beta の現行版から変わっている。** 配信では反映しないので、運営者が別に反映する。`,
        ]
      : []),
  ]);
}

async function main() {
  const env = process.env;
  const command = process.argv[2];
  if (env.GITHUB_ACTIONS !== "true" || !["plan", "deploy"].includes(command!))
    throw Error("Deploy Beta のワークフローから実行してください");
  checkRequest(env);

  const source = fromGitHub(REPO) as Source & {
    deployed: () => string | null;
  };
  const onBeta = deployedOn(BETA_WORKFLOW, deployJobName, DEPLOY_STEP)();
  const { sha, operation } = choose(
    env.DEPLOY_FREEZE,
    env.REQUESTED_SHA ?? "",
    deployedOn(DEV_WORKFLOW, devJobName, DEV_STEP),
    onBeta,
    source
  );
  checkEnvironmentOnGitHub();

  if (command === "plan") {
    if (git(["cat-file", "-e", `${sha}:${SELF}`]).status !== 0)
      throw Error("対象がこの配信の仕組みより古いので出せません");
    writePlan(sha, operation, onBeta, source.deployed());
    return output({ sha, operation });
  }

  if (git(["rev-parse", "HEAD"]).stdout.trim() !== sha)
    throw Error("取り出したコードが対象の SHA と一致しません");
  if (env.OPERATION !== operation)
    throw Error("承認を待つ間に Beta の状態が変わりました");
  checkApproval(github(`actions/runs/${env.GITHUB_RUN_ID}/approvals`), "beta");
  const configs = readEnvironments();
  const web = configs.beta.web;
  checkBuiltWeb(web, readConfig("web/dist/server/wrangler.json"));
  checkRelease(configs, "beta", env);
  if (readdirSync("apps/preview/dist/client").length === 0)
    throw Error("実行環境のクライアントがありません");

  const secret = env.BETA_GITHUB_CLIENT_SECRET;
  if (operation === "bootstrap" && !secret?.trim())
    throw Error("本番と同じ値の Client Secret が beta に登録されていません");
  const account = env.CLOUDFLARE_ACCOUNT_ID ?? "";
  const token = env.CLOUDFLARE_API_TOKEN ?? "";
  await verifyCloudflare(
    operation === "bootstrap" ? "bootstrap" : "migrate",
    account,
    token,
    web.d1_databases[0]!.database_id,
    { database: DATABASE, web: web.name }
  );
  const bookmark = readBookmark(
    readWrangler(account, token, [
      "d1",
      "time-travel",
      "info",
      DATABASE,
      "--config",
      CONFIG,
      "--json",
    ])
  );
  summary([
    `移行の前に本番の D1 を巻き戻せる時点: \`${bookmark}\` (${new Date().toISOString()})`,
  ]);

  const dir = mkdtempSync(join(tmpdir(), "p5stage-beta-"));
  try {
    const file = operation === "bootstrap" ? join(dir, "beta.json") : undefined;
    if (file)
      writeFileSync(file, JSON.stringify({ GITHUB_CLIENT_SECRET: secret }), {
        mode: 0o600,
      });
    deployBeta(operation, sha, file, wranglerRunner(account, token));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
