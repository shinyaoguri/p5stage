import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  applyToDev,
  verifyCloudflare,
  checkRequest,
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
  checkApprovalPolicy(policy, "beta");
  expect(() =>
    checkApprovalPolicy({ ...policy, can_admins_bypass: true }, "beta")
  ).toThrow();
  for (const reviewers of [
    [],
    [owner, owner],
    [{ type: "Team", reviewer: { login: "shinyaoguri" } }],
    [{ type: "User", reviewer: { login: "other" } }],
  ]) {
    expect(() =>
      checkApprovalPolicy(
        {
          ...policy,
          protection_rules: [{ type: "required_reviewers", reviewers }],
        },
        "beta"
      )
    ).toThrow();
  }
  expect(() =>
    checkApprovalPolicy({ ...policy, protection_rules: [] }, "beta")
  ).toThrow();
});

it("移行用と通常の Dev の資格情報を入れ替えない", () => {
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

describe("Dev に触る前に、接続先を照合する (#1268)", () => {
  const account = "a".repeat(32);
  const dev = readEnvironments().dev.web;
  const db = dev.d1_databases[0]!.database_id;
  const env = {
    DEPLOY_ENVIRONMENT: "dev-infra",
    DEPLOY_DATABASE_ID: db,
    DEPLOY_OAUTH_CLIENT_ID: dev.vars.GITHUB_CLIENT_ID,
    DEPLOY_TOKEN_NAME: "DEV_INFRA_CLOUDFLARE_API_TOKEN",
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: "dummy",
  };
  const migrate = [
    "d1",
    "migrations",
    "apply",
    "p5stage-dev",
    "--config",
    "apps/web/wrangler.dev.jsonc",
    "--remote",
  ];
  // Cloudflare のアカウントにあるデータベース。ID を引くと、名前が返る。
  const databases: Record<string, string> = {
    [db]: "p5stage-dev",
    [readEnvironments().production.web.d1_databases[0]!.database_id]: "p5stage",
    [readEnvironments().stats.d1_databases[0]!.database_id]: "p5stage-stats",
  };
  const cloudflare = (names = databases) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const id = String(url).split("/d1/database/")[1];
      return Response.json({
        success: true,
        result: id ? { name: names[id], uuid: id } : [],
      });
    });
  afterEach(() => vi.restoreAllMocks());

  /** 照合と適用を通し、実行した wrangler のコマンドを返す。 */
  async function apply({
    op = "migrate" as "migrate" | "bootstrap",
    configs = readEnvironments(),
    refs = env as Record<string, string | undefined>,
    secretFile = undefined as string | undefined,
    fail = undefined as string | undefined,
  } = {}) {
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      if (args[0] === fail) throw Error(fail);
    };
    const error = await applyToDev(
      op,
      sha,
      configs,
      refs,
      secretFile,
      () => run
    ).then(
      () => null,
      (e: Error) => e.message
    );
    return { calls, error };
  }

  it("全部そろえば、Dev の D1 だけに移行を当てる", async () => {
    const api = cloudflare();
    expect(await apply()).toEqual({ calls: [migrate], error: null });
    // 本番・Beta・統計の D1 には、照合でも触れない。
    expect(api.mock.calls.map(([url]) => String(url))).toEqual([
      `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${db}`,
    ]);
  });

  it.each(["production", "beta", "stats"] as const)(
    "設定が %s の D1 を指したら、GitHub の登録も同じ値でも何も実行しない",
    async (target) => {
      const api = cloudflare();
      const configs = readEnvironments();
      const other = target === "stats" ? configs.stats : configs[target].web;
      const id = other.d1_databases[0]!.database_id;
      configs.dev.web.d1_databases[0]!.database_id = id;
      const { calls, error } = await apply({
        configs,
        refs: { ...env, DEPLOY_DATABASE_ID: id },
      });
      expect(error).toContain("D1");
      expect(calls).toEqual([]);
      expect(api).not.toHaveBeenCalled();
    }
  );

  it("Dev と本番の ID を入れ替えても、GitHub の登録と Cloudflare の名前のどちらかで止まる", async () => {
    cloudflare();
    const configs = readEnvironments();
    const { production, beta } = configs;
    const id = production.web.d1_databases[0]!.database_id;
    configs.dev.web.d1_databases[0]!.database_id = id;
    for (const { web } of [production, beta])
      web.d1_databases[0]!.database_id = db;
    for (const DEPLOY_DATABASE_ID of [db, id]) {
      const { calls, error } = await apply({
        configs,
        refs: { ...env, DEPLOY_DATABASE_ID },
      });
      expect(error).toContain("D1");
      expect(calls).toEqual([]);
    }
  });

  it("Cloudflare の側の名前が違う・読めないときは、何も実行しない", async () => {
    const api = cloudflare({ ...databases, [db]: "p5stage" });
    for (const op of ["migrate", "bootstrap"] as const)
      expect(await apply({ op, secretFile: "/tmp/test.json" })).toEqual({
        calls: [],
        error: "D1 が一致しません",
      });
    api.mockResolvedValue(new Response(null, { status: 403 }));
    expect(await apply()).toMatchObject({ calls: [] });
    expect((await apply()).error).toContain("403");
  });

  it("GitHub の登録や資格情報の参照が違えば、何も実行しない", async () => {
    cloudflare();
    for (const key of Object.keys(env))
      for (const value of [undefined, "other"]) {
        // トークンの中身は Cloudflare が見る。ここで分かるのは、空かどうかだけ。
        if (key === "CLOUDFLARE_API_TOKEN" && value) continue;
        const { calls, error } = await apply({
          refs: { ...env, [key]: value },
        });
        expect(error, key).not.toBeNull();
        expect(calls, key).toEqual([]);
      }
  });

  it("初回は preview → Dev D1 → web。移行に失敗したら web を出さない", async () => {
    cloudflare();
    const deploy = (config: string) => [
      "deploy",
      "--config",
      config,
      "--message",
      sha,
    ];
    const all = [
      deploy("apps/preview/wrangler.dev.jsonc"),
      migrate,
      [
        ...deploy("apps/web/dist/server/wrangler.json"),
        "--secrets-file",
        "/tmp/test.json",
      ],
    ];
    const bootstrap = {
      op: "bootstrap",
      secretFile: "/tmp/test.json",
    } as const;
    expect(await apply(bootstrap)).toEqual({ calls: all, error: null });
    expect(await apply({ ...bootstrap, fail: "d1" })).toEqual({
      calls: all.slice(0, 2),
      error: "d1",
    });
    expect((await apply({ op: "bootstrap" })).calls).toEqual([]);
  });

  it("本番の D1 にも届くトークンを使うのは、照合を通る 2 つのジョブだけ", () => {
    const uses: string[] = [];
    for (const file of readdirSync(".github/workflows")) {
      const { jobs, ...rest } = parse(
        readFileSync(".github/workflows/" + file, "utf8")
      );
      expect(JSON.stringify(rest), file).not.toContain("secrets.DEV_INFRA_");
      for (const [name, job] of Object.entries<{
        environment?: string | { name: string };
        steps?: { run?: string }[];
      }>(jobs)) {
        const { environment } = job;
        const target =
          typeof environment === "object" ? environment.name : environment;
        // 名前を式で組み立てると、どの Environment を使うかをここで確かめられない。
        expect(target ?? "", `${file} ${name}`).not.toContain("${{");
        const holders = (job.steps ?? []).filter((step) =>
          JSON.stringify(step).includes("secrets.DEV_INFRA_")
        );
        if (target !== "dev-infra" && holders.length === 0) continue;
        uses.push(
          `${file} ${name} ${target}: ${holders.map((s) => s.run).join()}`
        );
      }
    }
    expect(uses.sort()).toEqual([
      "deploy-dev.yml migrate dev-infra: node scripts/deploy-dev.ts migrate",
      "dev-infra.yml apply dev-infra: node scripts/dev-infra.ts apply",
    ]);
  });
});

it("専用 workflow の秘密は適用のステップに限る", () => {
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

it("Beta には、同じ実行に対する所有者の承認が必要", () => {
  const item = {
    state: "approved",
    user: { login: "shinyaoguri" },
    environments: [{ name: "beta" }],
  };
  checkApproval([item], "beta");
  for (const approvals of [
    [],
    [{ ...item, state: "rejected" }],
    [{ ...item, user: { login: "other" } }],
    [{ ...item, environments: [{ name: "dev" }] }],
  ]) {
    expect(() => checkApproval(approvals, "beta")).toThrow();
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
