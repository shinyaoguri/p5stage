/**
 * Dev の D1 と Worker を、接続先を照合してから変える (#1268 / ADR 1268)。直接起動するのは、運営者が手で起こす
 * 初回開設と D1 移行 (dev-infra.yml)。普段の移行 (deploy-dev.ts) と Beta の配信 (deploy-beta.ts) も関数を使う。
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkBuiltWeb,
  checkDeploymentBranch,
  checkRelease,
  readConfig,
  readEnvironments,
  type Environments,
} from "./environments.ts";

type Operation = "bootstrap" | "migrate";
type Run = {
  head_sha: string;
  head_branch: string;
  event: string;
  conclusion: string | null;
};
const repo = "shinyaoguri/p5stage";
const owner = "shinyaoguri";

export function checkRequest(
  env: NodeJS.ProcessEnv,
  head: string,
  ci: Run | undefined
): Operation {
  if (
    env.GITHUB_REPOSITORY !== repo ||
    env.GITHUB_ACTOR !== owner ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    env.DEPLOY_FREEZE ||
    (env.OPERATION !== "bootstrap" && env.OPERATION !== "migrate")
  )
    throw Error("Dev の操作、実行者、凍結または再実行を確認してください");
  if (
    !/^[a-f0-9]{40}$/.test(head) ||
    env.REQUESTED_SHA !== head ||
    env.GITHUB_SHA !== head ||
    ci?.head_sha !== head ||
    ci.head_branch !== "main" ||
    ci.event !== "push" ||
    ci.conclusion !== "success"
  )
    throw Error("現在の main と対象 SHA、main の CI 成功記録が一致しません");
  return env.OPERATION;
}

type Rule = {
  type: string;
  reviewers?: { type: string; reviewer: { login: string } }[];
};
export function checkApprovalPolicy(
  policy: { can_admins_bypass: boolean; protection_rules: Rule[] },
  environment: string
) {
  const reviewers = policy.protection_rules.find(
    (r) => r.type === "required_reviewers"
  )?.reviewers;
  if (
    policy.can_admins_bypass !== false ||
    reviewers?.length !== 1 ||
    reviewers[0]?.type !== "User" ||
    reviewers[0].reviewer.login !== owner
  )
    throw Error(environment + " の承認設定を確認してください");
}

type Approval = {
  state: string;
  user: { login: string };
  environments: { name: string }[];
};
export function checkApproval(approvals: Approval[], environment: string) {
  if (
    !approvals.some(
      (a: Approval) =>
        a.state === "approved" &&
        a.user.login === owner &&
        a.environments.some((e) => e.name === environment)
    )
  )
    throw Error("この実行に対する運営者の承認がありません");
}

function runSteps(
  op: Operation,
  sha: string,
  secretFile: string | undefined,
  run: (args: string[]) => void
) {
  if (op === "bootstrap") {
    if (!secretFile) throw Error("Dev の OAuth secret が必要です");
    run([
      "deploy",
      "--config",
      "apps/preview/wrangler.dev.jsonc",
      "--message",
      sha,
    ]);
  }
  run([
    "d1",
    "migrations",
    "apply",
    "p5stage-dev",
    "--config",
    "apps/web/wrangler.dev.jsonc",
    "--remote",
  ]);
  if (op === "bootstrap" && secretFile)
    run([
      "deploy",
      "--config",
      "apps/web/dist/server/wrangler.json",
      "--message",
      sha,
      "--secrets-file",
      secretFile,
    ]);
}

export function github(path: string) {
  return JSON.parse(
    execFileSync(
      "gh",
      ["api", "--hostname", "github.com", "repos/" + repo + "/" + path],
      { encoding: "utf8" }
    )
  );
}

/** gh の資格情報や OAuth secret を Wrangler の環境変数に引き継がない。 */
export function wranglerRunner(account: string, token: string) {
  const { HOME, PATH } = process.env;
  return (args: string[]) => {
    execFileSync("node_modules/.bin/wrangler", args, {
      stdio: "inherit",
      env: {
        HOME,
        PATH,
        CI: "true",
        CLOUDFLARE_ACCOUNT_ID: account,
        CLOUDFLARE_API_TOKEN: token,
        WRANGLER_SEND_METRICS: "false",
      },
    });
  };
}

// 登録済みの web の OAuth secret を初回用の値で上書きしない。
export async function verifyCloudflare(
  op: Operation,
  account: string,
  token: string,
  db: string,
  names = { database: "p5stage-dev", web: "p5stage-web-dev" }
) {
  if (!/^[a-f0-9]{32}$/.test(account) || !token.trim())
    throw Error("Cloudflare の資格情報が必要です");
  const get = async (path: string) => {
    const r = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" + account + "/" + path,
      {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!r.ok)
      throw Error("Cloudflare の照合に失敗しました (" + r.status + ")");
    const json = (await r.json()) as {
      success: boolean;
      result: unknown;
      result_info?: { total_pages?: number; cursor?: string };
    };
    if (
      !json.success ||
      (json.result_info?.total_pages ?? 1) > 1 ||
      json.result_info?.cursor
    )
      throw Error("Cloudflare の設定をすべて取得できません");
    return json.result;
  };
  const actual = (await get("d1/database/" + db)) as {
    name: string;
    uuid: string;
  };
  if (actual.name !== names.database || actual.uuid !== db)
    throw Error("D1 が一致しません");
  if (op === "bootstrap") {
    const workers = (await get("workers/scripts")) as { id: string }[];
    if (workers.some((w) => w.id === names.web))
      throw Error(names.web + " は作成済みです");
  }
}

/**
 * Dev の D1 を変える唯一の入口。**接続先の照合を全部通るまで、wrangler を 1 度も呼ばない。**
 *
 * D1 の編集権限はデータベースごとに絞れず、このトークンは本番と Beta の D1 にも届く。人の承認の代わりに、次の
 * 3 つがそろうことを求める。1 つの書き誤りや入れ替えでは、そろわない。
 *   1. 設定: Dev の D1 が、本番・Beta・統計のどれとも違う (checkEnvironments)
 *   2. GitHub: Environment に登録した Dev の ID と、設定の ID が同じ (checkRelease)
 *   3. Cloudflare: その ID のデータベースの名前が、実際に p5stage-dev である (verifyCloudflare)
 */
export async function applyToDev(
  op: Operation,
  sha: string,
  configs: Environments,
  env: Record<string, string | undefined>,
  secretFile?: string,
  runner = wranglerRunner
) {
  checkRelease(configs, "dev-infra", env);
  const account = env.CLOUDFLARE_ACCOUNT_ID ?? "";
  const token = env.CLOUDFLARE_API_TOKEN ?? "";
  const id = configs.dev.web.d1_databases[0]!.database_id;
  await verifyCloudflare(op, account, token, id);
  runSteps(op, sha, secretFile, runner(account, token));
}

async function main() {
  const env = process.env;
  const stage = process.argv[2];
  if (
    (stage !== "plan" && stage !== "apply") ||
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REPOSITORY !== repo
  )
    throw Error("専用の GitHub Actions で実行してください");
  const head = github("git/ref/heads/main").object.sha;
  const ci = github(
    "actions/workflows/ci.yml/runs?branch=main&event=push&per_page=1&head_sha=" +
      head
  ).workflow_runs[0];
  const op = checkRequest(env, head, ci);
  checkDeploymentBranch(
    "dev",
    github("environments/dev"),
    github("environments/dev/deployment-branch-policies")
  );
  checkDeploymentBranch(
    "dev-infra",
    github("environments/dev-infra"),
    github("environments/dev-infra/deployment-branch-policies")
  );
  const configs = readEnvironments();
  const web = configs.dev.web;
  checkBuiltWeb(web, readConfig("web/dist/server/wrangler.json"));
  if (stage === "plan") {
    checkRelease(configs, "dev", env);
    appendFileSync(
      env.GITHUB_STEP_SUMMARY!,
      [
        "## Dev — " + op,
        "対象 SHA `" +
          head +
          "` / [main CI](https://github.com/" +
          repo +
          "/actions/runs/" +
          ci.id +
          ")",
        op === "bootstrap"
          ? "p5stage-preview-dev → p5stage-dev (D1) → p5stage-web-dev"
          : "p5stage-dev (D1) の移行のみ",
        "[移行ファイル](https://github.com/" +
          repo +
          "/tree/" +
          head +
          "/apps/web/migrations)",
        "",
      ].join("\n\n")
    );
    return;
  }
  const secret = env.DEV_GITHUB_CLIENT_SECRET;
  if (op === "bootstrap" && !secret?.trim())
    throw Error("Dev 専用 OAuth secret が未設定です");
  const dir = mkdtempSync(join(tmpdir(), "p5stage-dev-"));
  try {
    const file = op === "bootstrap" ? join(dir, "dev.json") : undefined;
    if (file)
      writeFileSync(
        file,
        JSON.stringify({ DEV_GITHUB_CLIENT_SECRET: secret }),
        { mode: 0o600 }
      );
    await applyToDev(op, head, configs, env, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
