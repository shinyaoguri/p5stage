import { expect, it } from "vitest";
import {
  readEnvironments,
  checkBuiltWeb,
  checkEnvironments,
  checkDeploymentBranch,
  checkRelease,
} from "../environments.ts";
import { BETA_OPEN } from "../../apps/web/src/lib/release/beta-open.ts";

it("Beta を開放する設定と、本番から Beta へ案内するかが食い違わない (#1604)", () => {
  expect(readEnvironments().beta.web.vars.BETA_OPEN).toBe(String(BETA_OPEN));
});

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
  configs.dev.web.d1_databases[0]!.database_id = "UNPROVISIONED_DEV_D1";
  expect(() => checkRelease(configs, "dev", {})).toThrow("準備中");
});

it("Beta に、データの接続先以外の本番の設定や Dev の設定を持ち込めない", () => {
  const configs = readEnvironments();
  const { production, beta, dev } = configs;
  for (const change of [
    { name: production.web.name },
    { routes: dev.web.routes },
    { r2_buckets: dev.web.r2_buckets },
    { r2_buckets: production.web.r2_buckets.slice(0, 1) },
    { d1_databases: dev.web.d1_databases },
    { ratelimits: dev.web.ratelimits },
    { ratelimits: production.web.ratelimits },
    { triggers: production.web.triggers },
    { secrets: { required: ["BETA_GITHUB_CLIENT_SECRET"] } },
    { analytics_engine_datasets: production.web.analytics_engine_datasets },
    { services: [{ binding: "web", service: production.web.name }] },
    {
      vars: {
        ...beta.web.vars,
        GITHUB_CLIENT_ID: dev.web.vars.GITHUB_CLIENT_ID!,
      },
    },
    // 自分のクラスとして持つと、ライブの部屋と Gist への送信が本番と 2 つに分かれる。
    { durable_objects: production.web.durable_objects },
    { migrations: production.web.migrations },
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

it("開発者の指定は Dev と Beta でそろえて本番に置かず、数値 ID の形を確かめる", () => {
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

it("管理画面は、Dev では本番と同じ管理者に開き、Beta では開かない (#1287)", () => {
  const { dev, beta, production } = readEnvironments();
  const admins = production.web.vars.ADMIN_GITHUB_IDS;
  expect(admins).toMatch(/^[1-9]/);
  expect(dev.web.vars.ADMIN_GITHUB_IDS).toBe(admins);
  expect(beta.web.vars.ADMIN_GITHUB_IDS).toBe("");

  for (const [target, value] of [
    ["dev", ""],
    ["dev", "12"],
    ["beta", admins!],
  ] as const) {
    const configs = readEnvironments();
    configs[target].web.vars.ADMIN_GITHUB_IDS = value;
    expect(() => checkEnvironments(configs), target).toThrow();
  }
});

it("Gist へのまとめての push は、Dev では開発者の全員に効かせる (#909)", () => {
  const { dev } = readEnvironments();
  expect(dev.web.vars.GIST_PUSH_USER_IDS).toBe(
    dev.web.vars.DEVELOPER_GITHUB_IDS
  );

  for (const value of [undefined, "12"]) {
    const configs = readEnvironments();
    if (value === undefined) delete configs.dev.web.vars.GIST_PUSH_USER_IDS;
    else configs.dev.web.vars.GIST_PUSH_USER_IDS = value;
    expect(() => checkEnvironments(configs), String(value)).toThrow();
  }
});

it("まとめての push を効かせる人は、同じ作品を保存する本番と Beta で同じにする (#909)", () => {
  const { beta, production } = readEnvironments();
  expect(beta.web.vars.GIST_PUSH_USER_IDS).toBe(
    production.web.vars.GIST_PUSH_USER_IDS
  );

  for (const target of ["beta", "production"] as const) {
    const configs = readEnvironments();
    delete configs[target].web.vars.GIST_PUSH_USER_IDS;
    expect(() => checkEnvironments(configs), target).toThrow();
  }
  for (const value of ["12", "12,34"]) {
    const configs = readEnvironments();
    configs.production.web.vars.GIST_PUSH_USER_IDS = value;
    expect(() => checkEnvironments(configs), value).toThrow();
    configs.beta.web.vars.GIST_PUSH_USER_IDS = value;
    expect(() => checkEnvironments(configs), value).not.toThrow();
  }
});

it.each(["BETA_CLOSED", "BETA_OPEN"])(
  "%s は、true か false だけを受け付ける",
  (name) => {
    for (const value of ["true", "false"]) {
      const configs = readEnvironments();
      configs.beta.web.vars[name] = value;
      expect(() => checkEnvironments(configs), value).not.toThrow();
    }
    for (const value of [undefined, "", "1", "TRUE"]) {
      const configs = readEnvironments();
      if (value === undefined) delete configs.beta.web.vars[name];
      else configs.beta.web.vars[name] = value;
      expect(() => checkEnvironments(configs), String(value)).toThrow(name);
    }
  }
);

it("Dev が本番のデータ・認証・Durable Objects を指したら止める", () => {
  const { production, beta } = readEnvironments();
  const cases: [string, (dev: typeof production.web) => void][] = [
    [
      "D1",
      (dev) => {
        dev.d1_databases[0]!.database_id =
          production.web.d1_databases[0]!.database_id;
      },
    ],
    [
      "D1",
      (dev) => {
        // 大文字で書いても同じデータベースを指す。
        dev.d1_databases[0]!.database_id =
          production.web.d1_databases[0]!.database_id.toUpperCase();
      },
    ],
    [
      "R2",
      (dev) => {
        dev.r2_buckets[1]!.bucket_name =
          production.web.r2_buckets[1]!.bucket_name;
      },
    ],
    [
      "OAuth",
      (dev) => {
        dev.vars.GITHUB_CLIENT_ID = production.web.vars.GITHUB_CLIENT_ID!;
      },
    ],
    ["dev web", (dev) => (dev.durable_objects = beta.web.durable_objects)],
    ["dev web", (dev) => (dev.secrets = beta.web.secrets)],
  ];
  for (const [message, change] of cases) {
    const configs = readEnvironments();
    change(configs.dev.web);
    expect(() => checkEnvironments(configs), message).toThrow(message);
  }
});

it("Beta は本番と同じデータと認証を使い、片方だけの付け替えを検出する", () => {
  const { production, beta } = readEnvironments();
  expect(beta.web.d1_databases).toEqual(production.web.d1_databases);
  expect(beta.web.r2_buckets).toEqual(production.web.r2_buckets);
  expect(beta.web.vars.GITHUB_CLIENT_ID).toBe(
    production.web.vars.GITHUB_CLIENT_ID
  );
  for (const target of ["production", "beta"] as const) {
    const id = "12345678-1234-1234-1234-123456789012";
    const configs = readEnvironments();
    configs[target].web.d1_databases[0]!.database_id = id;
    expect(() => checkEnvironments(configs), target).toThrow("beta web");
    const next = readEnvironments();
    next[target].web.vars.GITHUB_CLIENT_ID = "TestClientIdForBeta1";
    expect(() => checkEnvironments(next), target).toThrow("beta web");
  }
});

it("配信へ渡す環境、公開 ID、資格情報の参照のすべてを確認する", () => {
  const configs = readEnvironments();
  const web = configs.beta.web;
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
    migrations: [],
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
    { d1_databases: dev.web.d1_databases },
    { durable_objects: production.web.durable_objects },
    { migrations: production.web.migrations },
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
