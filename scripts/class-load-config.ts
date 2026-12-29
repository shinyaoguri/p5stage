/** 授業の一斉アクセスを測る Worker の設定 (#801)。本体のビルド結果から、本番の接続先を全部外す。 */

import { LOAD_HOST } from "./class-load.ts";

export const LOAD_NAME = "p5stage-load-test";
export const LOAD_BUCKETS = {
  CONTENT: "p5stage-load-test-content",
  BLOBS: "p5stage-load-test-assets",
} as const;

/** 手元で立てる場所。Worker は Cloudflare の上でも、自分をここにいる本体として動かす。 */
export const LOCAL_ORIGIN = "http://localhost:8798";

/** ビルド結果からそのまま使ってよい欄。知らない欄 (新しいバインディングなど) は持ち込まない。 */
const KEPT = [
  "compatibility_date",
  "compatibility_flags",
  "rules",
  "assets",
  "durable_objects",
  "migrations",
] as const;

export function isolatedConfig(
  built: Record<string, unknown>,
  { databaseId, key }: { databaseId: string; key: string }
): Record<string, unknown> {
  if (built.main !== "entry.mjs") throw new Error("ビルド結果の入口が違う");
  const limits = built.ratelimits as { name: string; simple: unknown }[];
  return {
    ...Object.fromEntries(KEPT.map((field) => [field, built[field]])),
    name: LOAD_NAME,
    main: "classroom-worker.mjs",
    no_bundle: false,
    workers_dev: false,
    preview_urls: false,
    // 既にあるワイルドカードの DNS に乗る。経路は Worker と一緒に消える。
    routes: [{ pattern: `${LOAD_HOST}/*`, zone_name: "p5stage.org" }],
    triggers: { crons: [] },
    observability: { enabled: true },
    d1_databases: [
      {
        binding: "DB",
        database_name: LOAD_NAME,
        database_id: databaseId,
        migrations_dir: "../../migrations",
      },
    ],
    r2_buckets: Object.entries(LOAD_BUCKETS).map(([binding, bucket_name]) => ({
      binding,
      bucket_name,
    })),
    // 数え方の枠は番号で決まる。本番・Beta・Dev の番号と分ける。
    ratelimits: limits.map(({ name, simple }, i) => ({
      name,
      namespace_id: String(801_001 + i),
      simple,
    })),
    vars: {
      LOAD_KEY: key,
      PUBLIC_WEB_ORIGIN: LOCAL_ORIGIN,
      PUBLIC_PREVIEW_ORIGIN: "http://localhost:8799",
      PUBLIC_ASSETS_ORIGIN: "http://assets.localhost:8798",
      PUBLIC_CAST_ORIGIN: "http://cast.localhost:8798",
      PUBLIC_SKETCH_ORIGIN_TEMPLATE: "http://s-{key}.localhost:8799",
      PUBLIC_CAST_RUN_ORIGIN_TEMPLATE: "http://c-{key}.localhost:8799",
      PUBLIC_STATS_ORIGIN: "",
      PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
      GITHUB_CLIENT_ID: "load-test",
      GITHUB_CLIENT_SECRET: "load-test",
      // ループバックの、誰も待っていない番号。本物の GitHub へは出ていかない。
      GITHUB_TEST_ORIGIN: "http://127.0.0.1:9",
    },
  };
}
