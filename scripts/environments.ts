/** 配信の前に環境を照合する。秘密の値も Cloudflare API も使わない (#1146)。 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parseConfigFileTextToJson } from "typescript";
import {
  checkOrigins,
  environmentOrigins,
  hostSuffix,
  type Environment,
} from "../packages/shared/src/environment.ts";

type Target = Exclude<Environment, "production">;
interface Config {
  name: string;
  vars: Record<string, string>;
  routes: unknown[];
  d1_databases: {
    database_id: string;
    database_name: string;
    binding: string;
  }[];
  r2_buckets: { binding: string; bucket_name: string }[];
  ratelimits: { name: string; namespace_id: string; simple: unknown }[];
  [field: string]: unknown;
}
export type Environments = Record<
  Environment,
  { web: Config; preview: Config }
> & {
  stats: Config;
};

export function parseConfig(name: string, text: string): Config {
  const { config, error } = parseConfigFileTextToJson(name, text);
  if (error) throw new Error(name + " の設定を読めません");
  return config;
}

export function readConfig(relative: string): Config {
  const file = new URL("../apps/" + relative, import.meta.url);
  return parseConfig(file.pathname, readFileSync(file, "utf8"));
}

export function readEnvironments(): Environments {
  const pair = (suffix: string) => ({
    web: readConfig("web/wrangler" + suffix + ".jsonc"),
    preview: readConfig("preview/wrangler" + suffix + ".jsonc"),
  });
  return {
    production: pair(""),
    dev: pair(".dev"),
    beta: pair(".beta"),
    stats: readConfig("stats/wrangler.jsonc"),
  };
}

// 実値や secret をログに残さない。未知の binding も自動では許さない。
function same(actual: unknown, expected: unknown, field: string) {
  if (!isDeepStrictEqual(actual, expected))
    throw new Error(field + " の環境設定が一致しません");
}

function unique(ids: Set<string>, value: string, field: string) {
  if (!value?.trim() || ids.has(value))
    throw new Error(field + " が未設定または重複しています");
  ids.add(value);
}

/** Dev の接続先。保存先も Durable Objects も自分のものだけを持ち、発行前の ID は仮の名前を許す。 */
function isolatedData(web: Config, production: Config) {
  const dbId = web.d1_databases[0]?.database_id;
  const client = web.vars.GITHUB_CLIENT_ID;
  if (
    !dbId ||
    (dbId !== "UNPROVISIONED_DEV_D1" &&
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(dbId))
  )
    throw new Error("dev D1 ID");
  if (
    !client ||
    (client !== "UNPROVISIONED_DEV_OAUTH" && !/^[A-Za-z0-9]{20}$/.test(client))
  )
    throw new Error("dev OAuth ID");
  return {
    client,
    bindings: {
      d1_databases: [
        { binding: "DB", database_name: "p5stage-dev", database_id: dbId },
      ],
      r2_buckets: production.r2_buckets.map(({ binding, bucket_name }) => ({
        binding,
        bucket_name: bucket_name + "-dev",
      })),
      durable_objects: production.durable_objects,
      migrations: production.migrations,
      secrets: { required: ["DEV_GITHUB_CLIENT_SECRET"] },
    },
  };
}

/**
 * Beta の接続先 (ADR 1214)。本番と同じデータと認証を使い、Durable Objects は本番の Worker の
 * クラスに結び付ける。自分のクラスを持たないので migrations は無い。
 */
function sharedData(production: Config) {
  const { bindings } = production.durable_objects as { bindings: object[] };
  return {
    client: production.vars.GITHUB_CLIENT_ID,
    bindings: {
      d1_databases: production.d1_databases,
      r2_buckets: production.r2_buckets,
      durable_objects: {
        bindings: bindings.map((binding) => ({
          ...binding,
          script_name: production.name,
        })),
      },
      secrets: { required: ["GITHUB_CLIENT_SECRET"] },
    },
  };
}

export function checkEnvironments(configs: Environments) {
  const { production, stats } = configs;
  for (const app of ["web", "preview"] as const) {
    same(
      checkOrigins(production[app].vars, app),
      "production",
      app + " 本番オリジン"
    );
    same(production[app].name, "p5stage-" + app, app + " 本番 Worker");
  }
  same(
    production.web.vars.DEVELOPER_GITHUB_IDS,
    undefined,
    "本番の開発者の指定"
  );
  // 空や書き誤りは、開くのではなく誰も入れない Dev になる。配る前に気付けるようにする (#1189)。
  // 書き間違いを「開いている」と読まない。
  const { BETA_CLOSED: closed, BETA_OPEN: open } = configs.beta.web.vars;
  if (
    (closed !== "true" && closed !== "false") ||
    (open !== "true" && open !== "false")
  )
    throw new Error(
      'BETA_CLOSED と BETA_OPEN は "true" か "false" にしてください'
    );
  const developers = configs.dev.web.vars.DEVELOPER_GITHUB_IDS;
  if (!developers || !/^[1-9][0-9]*(,[1-9][0-9]*)*$/.test(developers))
    throw new Error("Dev の開発者の指定が数値 ID のカンマ区切りではありません");
  same(
    production.web.durable_objects,
    {
      bindings: [
        { name: "SKETCH_CHANNEL", class_name: "SketchChannel" },
        { name: "GIST_SYNC_QUEUE", class_name: "GistSyncQueue" },
      ],
    },
    "Durable Objects"
  );
  const databases = new Set<string>(),
    clients = new Set<string>(),
    limits = new Set<string>(),
    buckets = new Set<string>();
  // Beta は本番と同じデータと認証を使う (ADR 1214) ので、ここでは数えず、下で本番との一致を求める。
  for (const worker of [production.web, stats, configs.dev.web]) {
    for (const db of worker.d1_databases)
      unique(databases, db.database_id.toLowerCase(), "D1");
    for (const r2 of worker.r2_buckets ?? [])
      unique(buckets, r2.bucket_name, "R2");
    if (worker !== stats)
      unique(clients, worker.vars.GITHUB_CLIENT_ID ?? "", "OAuth");
  }
  for (const worker of [
    production.web,
    stats,
    configs.dev.web,
    configs.beta.web,
  ])
    for (const rate of worker.ratelimits)
      unique(limits, rate.namespace_id, "rate limit");
  for (const target of ["dev", "beta"] as const) {
    const { web, preview } = configs[target];
    const suffix = hostSuffix(target);
    const custom = (pattern: string) => ({ pattern, custom_domain: true });
    const route = (host: string) => ({
      pattern: host + "/*",
      zone_name: "p5stage.org",
    });
    const { PUBLIC_ASSETS_ORIGIN, ...origins } = environmentOrigins(target);
    const common = {
      workers_dev: false,
      preview_urls: false,
      observability: { enabled: true },
    };
    const vars = { P5STAGE_ENVIRONMENT: target, ...origins };
    const base = (app: "web" | "preview") => {
      const prod = production[app];
      return {
        ...common,
        $schema: prod.$schema,
        main: prod.main,
        compatibility_date: prod.compatibility_date,
        name: "p5stage-" + app + "-" + target,
      };
    };
    same(
      preview,
      {
        ...base("preview"),
        assets: {
          binding: "ASSETS",
          directory: "./dist/client",
          run_worker_first: true,
        },
        routes: [custom("preview" + suffix), route("*" + suffix)],
        vars,
      },
      target + " preview"
    );

    const push = production.web.vars.GIST_PUSH_USER_IDS;
    const productionPush =
      push === undefined ? {} : { GIST_PUSH_USER_IDS: push };
    const data =
      target === "dev"
        ? isolatedData(web, production.web)
        : sharedData(production.web);
    same(
      web,
      {
        ...base("web"),
        compatibility_flags: production.web.compatibility_flags,
        routes: [
          target + ".p5stage.org",
          "cast" + suffix,
          "assets" + suffix,
        ].flatMap((host) => [custom(host), route(host)]),
        assets: { run_worker_first: true },
        triggers: { crons: [] },
        ...data.bindings,
        ratelimits: production.web.ratelimits.map(
          ({ name, namespace_id, simple }) => ({
            name,
            simple,
            namespace_id:
              namespace_id.slice(0, -1) + (target === "dev" ? "2" : "3"),
          })
        ),
        vars: {
          ...vars,
          PUBLIC_ASSETS_ORIGIN,
          GITHUB_CLIENT_ID: data.client,
          // Beta の管理画面は本番のデータを読み書きするので開かない (#1287)。
          ADMIN_GITHUB_IDS:
            target === "dev" ? production.web.vars.ADMIN_GITHUB_IDS : "",
          DEVELOPER_GITHUB_IDS: developers,
          // Gist へのまとめての push は、本番の既定を変える前に Dev の全員で確かめる (#909)。
          // Beta は本番と同じ作品を保存するので、本番と同じ値にそろえる (本番に無ければ置かない)。
          ...(target === "beta"
            ? { BETA_CLOSED: closed, BETA_OPEN: open, ...productionPush }
            : { GIST_PUSH_USER_IDS: developers }),
          PUBLIC_STATS_ORIGIN: "",
          PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
          ASSET_GC_GRACE_HOURS: production.web.vars.ASSET_GC_GRACE_HOURS,
        },
      },
      target + " web"
    );
  }
}

/** GitHub の「制限なし」や、同名のタグにも開く設定を許さない (#1158)。 */
export function checkDeploymentBranch(
  target: Target | "dev-infra",
  env: {
    name: string;
    deployment_branch_policy: {
      protected_branches: boolean;
      custom_branch_policies: boolean;
    } | null;
  },
  rules: {
    total_count: number;
    branch_policies: { type: string; name: string }[];
  }
) {
  same(env.name, target, "GitHub Environment");
  same(
    env.deployment_branch_policy?.protected_branches,
    false,
    "protected_branches"
  );
  same(
    env.deployment_branch_policy?.custom_branch_policies,
    true,
    "custom_branch_policies"
  );
  same(rules.total_count, 1, "配信規則数");
  same(
    rules.branch_policies.map(({ type, name }) => [type, name]),
    [["branch", "main"]],
    "配信ブランチ"
  );
}

// 配信ジョブが選んだ GitHub Environment とそこに登録した公開 ID・資格情報の参照名を照合する。
export function checkRelease(
  configs: Environments,
  target: Target | "dev-infra",
  refs: Record<string, string | undefined>
) {
  checkEnvironments(configs);
  const web = configs[target === "dev-infra" ? "dev" : target].web;
  const db = web.d1_databases[0]?.database_id;
  const client = web.vars.GITHUB_CLIENT_ID;
  if (
    !db ||
    !client ||
    db.startsWith("UNPROVISIONED") ||
    client.startsWith("UNPROVISIONED")
  )
    throw new Error(target + " の D1 / OAuth は準備中です");
  same(refs.DEPLOY_ENVIRONMENT, target, "GitHub Environment");
  same(refs.DEPLOY_DATABASE_ID, db, "D1");
  same(refs.DEPLOY_OAUTH_CLIENT_ID, client, "OAuth");
  same(
    refs.DEPLOY_TOKEN_NAME,
    target.toUpperCase().replace("-", "_") + "_CLOUDFLARE_API_TOKEN",
    "配信資格情報"
  );
}

/** Astro が出力した配信用設定でも接続先を再確認する。 */
export function checkBuiltWeb(source: Config, built: Config) {
  for (const field of [
    "name",
    "routes",
    "workers_dev",
    "preview_urls",
    "vars",
    "secrets",
    "ratelimits",
    "r2_buckets",
    "durable_objects",
    "triggers",
  ]) {
    same(built[field], source[field], "build " + field);
  }
  // Durable Objects のクラスを持たない Beta の設定には無く、Astro は空の配列にして出力する。
  same(built.migrations, source.migrations ?? [], "build migrations");
  same(
    built.d1_databases,
    source.d1_databases.map((db) => ({
      ...db,
      migrations_dir: "../../migrations",
    })),
    "build D1"
  );
  const production = source.name === "p5stage-web";
  same(
    built.assets,
    {
      binding: "ASSETS",
      directory: "../client",
      ...(production ? {} : { run_worker_first: true }),
    },
    "build assets"
  );
  same(
    built.analytics_engine_datasets,
    production ? source.analytics_engine_datasets : [],
    "build analytics_engine_datasets"
  );
  for (const field of ["services", "kv_namespaces", "secrets_store_secrets"])
    same(built[field], [], "build " + field);
}
