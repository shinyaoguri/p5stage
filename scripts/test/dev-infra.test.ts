import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  verifyCloudflare,
  checkRequest,
  runSteps,
  checkApprovalPolicy,
  checkApproval,
} from "../dev-infra";
import { readEnvironments, checkRelease } from "../environments";

const sha = "a".repeat(40);
const request = {
  GITHUB_REPOSITORY: "shinyaoguri/p5stage",
  GITHUB_ACTOR: "shinyaoguri",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: sha,
  REQUESTED_SHA: sha,
  OPERATION: "bootstrap",
};

it("所有者の新しい要求と main の先端・成功した push CI が揃う場合だけ進む", () => {
  const run = {
    head_sha: sha,
    head_branch: "main",
    event: "push",
    conclusion: "success",
  };
  checkRequest(request, sha, run);
  for (const change of [
    { GITHUB_ACTOR: "other" },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF: "refs/tags/main" },
    { REQUESTED_SHA: "a".repeat(8) },
    { GITHUB_SHA: "b".repeat(40) },
    { OPERATION: "production" },
    { DEPLOY_FREEZE: "1" },
    { GITHUB_REPOSITORY: "other/p5stage" },
  ])
    expect(() => checkRequest({ ...request, ...change }, sha, run)).toThrow();
  expect(() => checkRequest(request, "b".repeat(40), run)).toThrow();
  for (const change of [
    { head_branch: "other" },
    { head_sha: "b".repeat(40) },
    { event: "pull_request" },
    { conclusion: "failure" },
    { conclusion: null },
  ]) {
    expect(() => checkRequest(request, sha, { ...run, ...change })).toThrow();
  }
  expect(() => checkRequest(request, sha, undefined)).toThrow();
});

it("承認の省略や、運営者以外の承認を許さない", () => {
  const owner = { type: "User", reviewer: { login: "shinyaoguri" } };
  const policy = {
    can_admins_bypass: false,
    protection_rules: [{ type: "required_reviewers", reviewers: [owner] }],
  };
  checkApprovalPolicy(policy);
  expect(() =>
    checkApprovalPolicy({ ...policy, can_admins_bypass: true })
  ).toThrow();
  for (const reviewers of [
    [],
    [owner, owner],
    [{ type: "Team", reviewer: { login: "shinyaoguri" } }],
    [{ type: "User", reviewer: { login: "other" } }],
  ]) {
    expect(() =>
      checkApprovalPolicy({
        ...policy,
        protection_rules: [{ type: "required_reviewers", reviewers }],
      })
    ).toThrow();
  }
  expect(() =>
    checkApprovalPolicy({ ...policy, protection_rules: [] })
  ).toThrow();
});

it("承認用と通常の Dev の資格情報を入れ替えない", () => {
  const configs = readEnvironments();
  const web = configs.dev.web;
  const refs = {
    DEPLOY_ENVIRONMENT: "dev-infra",
    DEPLOY_DATABASE_ID: web.d1_databases[0]!.database_id,
    DEPLOY_OAUTH_CLIENT_ID: web.vars.GITHUB_CLIENT_ID,
    DEPLOY_TOKEN_NAME: "DEV_INFRA_CLOUDFLARE_API_TOKEN",
  };
  checkRelease(configs, "dev-infra", refs);
  expect(() => checkRelease(configs, "dev", refs)).toThrow();
  for (const DEPLOY_TOKEN_NAME of [
    "CLOUDFLARE_API_TOKEN",
    "DEV_CLOUDFLARE_API_TOKEN",
    undefined,
  ]) {
    expect(() =>
      checkRelease(configs, "dev-infra", { ...refs, DEPLOY_TOKEN_NAME })
    ).toThrow();
  }
});

it("初回は preview → Dev D1 → web。移行だけなら Worker を更新しない", () => {
  const calls: string[][] = [];
  runSteps("bootstrap", sha, "/tmp/test.json", (args) => calls.push(args));
  expect(calls).toEqual([
    ["deploy", "--config", "apps/preview/wrangler.dev.jsonc", "--message", sha],
    [
      "d1",
      "migrations",
      "apply",
      "p5stage-dev",
      "--config",
      "apps/web/wrangler.dev.jsonc",
      "--remote",
    ],
    [
      "deploy",
      "--config",
      "apps/web/dist/server/wrangler.json",
      "--message",
      sha,
      "--secrets-file",
      "/tmp/test.json",
    ],
  ]);
  const only: string[][] = [];
  runSteps("migrate", sha, undefined, (args) => only.push(args));
  expect(only).toEqual([calls[1]]);
  const failed: string[][] = [];
  expect(() =>
    runSteps("bootstrap", sha, "/tmp/test.json", (args) => {
      failed.push(args);
      if (args[0] === "d1") throw Error("migration");
    })
  ).toThrow("migration");
  expect(failed).toEqual(calls.slice(0, 2));
  expect(() =>
    runSteps("bootstrap", sha, undefined, (args) => failed.push(args))
  ).toThrow();
  expect(failed).toHaveLength(2);
});

it("専用 workflow の秘密は承認後の適用ステップに限る", () => {
  const body = readFileSync(".github/workflows/dev-infra.yml", "utf8");
  const wf = parse(body);
  expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
  expect(wf.jobs.apply.environment).toBe("dev-infra");
  expect(wf.jobs.plan.environment).toEqual({ name: "dev", deployment: false });
  expect(wf.jobs.apply.needs).toBe("plan");
  expect(wf.concurrency).toEqual({
    group: "deploy-dev",
    "cancel-in-progress": false,
  });
  expect(body).not.toMatch(
    /secrets\.CLOUDFLARE_|secrets: inherit|continue-on-error/
  );
  expect(JSON.stringify(wf.jobs.plan)).not.toContain("secrets.");
  const steps = wf.jobs.apply.steps;
  expect(JSON.stringify(steps.slice(0, -1))).not.toContain("secrets.");
  expect(steps.at(-1).run).toBe("node scripts/dev-infra.ts apply");
  expect(steps.at(-1).env.CLOUDFLARE_API_TOKEN).toContain(
    "secrets.DEV_INFRA_CLOUDFLARE_API_TOKEN"
  );
});

it("同じ実行の dev-infra に対する所有者の承認が必要", () => {
  const item = {
    state: "approved",
    user: { login: "shinyaoguri" },
    environments: [{ name: "dev-infra" }],
  };
  checkApproval([item]);
  for (const approvals of [
    [],
    [{ ...item, state: "rejected" }],
    [{ ...item, user: { login: "other" } }],
    [{ ...item, environments: [{ name: "dev" }] }],
  ]) {
    expect(() => checkApproval(approvals)).toThrow();
  }
});

it("Dev D1 の ID と名前を照合し、既存の web への初回適用を拒否する", async () => {
  const account = "a".repeat(32);
  const db = "12345678-1234-1234-1234-123456789012";
  const check = (op: "bootstrap" | "migrate") =>
    verifyCloudflare(op, account, "dummy", db);
  const reply = (result: unknown) => Response.json({ success: true, result });
  const ok = () => reply({ name: "p5stage-dev", uuid: db });
  const api = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("unexpected API"));
  try {
    for (const result of [
      { name: "p5stage", uuid: db },
      { name: "p5stage-dev", uuid: "other" },
    ]) {
      api.mockResolvedValueOnce(reply(result));
      await expect(check("bootstrap")).rejects.toThrow("D1");
    }
    api
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(reply([{ id: "p5stage-web-dev" }]));
    await expect(check("bootstrap")).rejects.toThrow("作成済み");
    api
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(reply([{ id: "p5stage-web" }]));
    await check("bootstrap");
    api.mockResolvedValueOnce(ok());
    await check("migrate");
    expect(api.mock.calls.at(-1)?.[0]).toBe(
      "https://api.cloudflare.com/client/v4/accounts/" +
        account +
        "/d1/database/" +
        db
    );
  } finally {
    api.mockRestore();
  }
});
