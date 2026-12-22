import { expect, it } from "vitest";
import {
  readEnvironments,
  checkBuiltWeb,
  checkEnvironments,
  checkDeploymentBranch,
  checkRelease,
} from "../environments.ts";

it("Dev の配信は main ブランチ 1 件だけを許し、同名のタグや追加の規則も断る", () => {
  const env = {
    name: "dev",
    deployment_branch_policy: {
      protected_branches: false,
      custom_branch_policies: true,
    },
  };
  const main = { name: "main", type: "branch" };
  const rules = { total_count: 1, branch_policies: [main] };
  checkDeploymentBranch("dev", env, rules);
  for (const change of [
    { name: "beta" },
    { deployment_branch_policy: null },
    {
      deployment_branch_policy: {
        protected_branches: true,
        custom_branch_policies: false,
      },
    },
  ]) {
    expect(() =>
      checkDeploymentBranch("dev", { ...env, ...change }, rules)
    ).toThrow();
  }
  for (const change of [
    { total_count: 2 },
    { branch_policies: [] },
    { branch_policies: [main, { type: "branch", name: "*" }] },
    { branch_policies: [{ ...main, name: "main*" }] },
    { branch_policies: [{ ...main, type: "tag" }] },
  ]) {
    expect(() =>
      checkDeploymentBranch("dev", env, { ...rules, ...change })
    ).toThrow();
  }
});

it("実際の設定を検査でき、未発行の ID では配信できない", () => {
  const configs = readEnvironments();
  checkEnvironments(configs);
  configs.beta.web.d1_databases[0]!.database_id = "UNPROVISIONED_BETA_D1";
  expect(() => checkRelease(configs, "beta", {})).toThrow("準備中");
});

it("本番の binding や別環境の設定を持ち込めない", () => {
  const configs = readEnvironments();
  const { production, beta, dev } = configs;
  for (const change of [
    { name: production.web.name },
    { routes: dev.web.routes },
    { r2_buckets: production.web.r2_buckets },
    { d1_databases: production.web.d1_databases },
    { ratelimits: dev.web.ratelimits },
    { triggers: production.web.triggers },
    { secrets: { required: ["GITHUB_CLIENT_SECRET"] } },
    { analytics_engine_datasets: production.web.analytics_engine_datasets },
    { services: [{ binding: "web", service: production.web.name }] },
    {
      vars: {
        ...beta.web.vars,
        GITHUB_CLIENT_ID: production.web.vars.GITHUB_CLIENT_ID!,
      },
    },
    {
      durable_objects: {
        bindings: [
          {
            name: "SKETCH_CHANNEL",
            class_name: "SketchChannel",
            script_name: production.web.name,
          },
        ],
      },
    },
  ]) {
    expect(() =>
      checkEnvironments({
        ...configs,
        beta: { ...beta, web: { ...beta.web, ...change } },
      })
    ).toThrow();
  }
  expect(() =>
    checkEnvironments({ ...configs, dev: { ...dev, preview: beta.preview } })
  ).toThrow();
});

it("開発者の指定は Dev だけに置き、数値 ID の形を確かめる", () => {
  checkEnvironments(readEnvironments());
  for (const ids of [undefined, "", "octocat", "012", "12,", "12, 34"]) {
    const configs = readEnvironments();
    if (ids === undefined) delete configs.dev.web.vars.DEVELOPER_GITHUB_IDS;
    else configs.dev.web.vars.DEVELOPER_GITHUB_IDS = ids;
    expect(() => checkEnvironments(configs), String(ids)).toThrow("開発者");
  }
  for (const other of ["beta", "production"] as const) {
    const configs = readEnvironments();
    configs[other].web.vars.DEVELOPER_GITHUB_IDS = "12";
    expect(() => checkEnvironments(configs), other).toThrow();
  }
});

it("同じデータベースや同じ OAuth アプリへの付け替えを検出する", () => {
  for (const other of ["production", "dev"] as const) {
    const configs = readEnvironments();
    const beta = configs.beta.web;
    beta.d1_databases[0]!.database_id =
      configs[other].web.d1_databases[0]!.database_id;
    expect(() => checkEnvironments(configs)).toThrow("D1");
    const next = readEnvironments();
    next.beta.web.vars.GITHUB_CLIENT_ID =
      next[other].web.vars.GITHUB_CLIENT_ID!;
    expect(() => checkEnvironments(next)).toThrow("OAuth");
  }
});

it("配信へ渡す環境、公開 ID、資格情報の参照のすべてを確認する", () => {
  const configs = readEnvironments();
  const web = configs.beta.web;
  web.d1_databases[0]!.database_id = "12345678-1234-1234-1234-123456789012";
  web.vars.GITHUB_CLIENT_ID = "TestClientIdForBeta1";
  const refs = {
    DEPLOY_ENVIRONMENT: "beta",
    DEPLOY_DATABASE_ID: web.d1_databases[0]!.database_id,
    DEPLOY_OAUTH_CLIENT_ID: web.vars.GITHUB_CLIENT_ID,
    DEPLOY_TOKEN_NAME: "BETA_CLOUDFLARE_API_TOKEN",
  };
  checkRelease(configs, "beta", refs);
  for (const key of Object.keys(refs)) {
    expect(() =>
      checkRelease(configs, "beta", { ...refs, [key]: "production" })
    ).toThrow();
    expect(() =>
      checkRelease(configs, "beta", { ...refs, [key]: undefined })
    ).toThrow();
  }
});

it("Astro の出力で本番の接続先や別の配信先に変わっていたら止める", () => {
  const { dev, beta, production } = readEnvironments();
  const source = beta.web;
  const built = {
    ...source,
    assets: {
      binding: "ASSETS",
      directory: "../client",
      run_worker_first: true,
    },
    d1_databases: source.d1_databases.map((db) => ({
      ...db,
      migrations_dir: "../../migrations",
    })),
    services: [],
    analytics_engine_datasets: [],
    kv_namespaces: [],
    secrets_store_secrets: [],
  };
  checkBuiltWeb(source, built);
  for (const change of [
    { name: dev.web.name },
    { vars: production.web.vars },
    { d1_databases: production.web.d1_databases },
    { assets: { ...built.assets, run_worker_first: false } },
    { services: [{ service: production.web.name }] },
  ])
    expect(() => checkBuiltWeb(source, { ...built, ...change })).toThrow();
});

it("本番用のビルドは静的配信と閲覧集計の本番設定だけを許す", () => {
  const { production } = readEnvironments();
  const source = production.web;
  const built = {
    ...source,
    assets: { binding: "ASSETS", directory: "../client" },
    d1_databases: source.d1_databases.map((db) => ({
      ...db,
      migrations_dir: "../../migrations",
    })),
    services: [],
    kv_namespaces: [],
    secrets_store_secrets: [],
  };
  checkBuiltWeb(source, built);
  expect(() =>
    checkBuiltWeb(source, { ...built, analytics_engine_datasets: [] })
  ).toThrow();
  expect(() =>
    checkBuiltWeb(source, {
      ...built,
      assets: { ...built.assets, run_worker_first: true },
    })
  ).toThrow();
});
