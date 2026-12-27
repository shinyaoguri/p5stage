/**
 * E2E で立てる web の D1 と R2 を用意する (#1501)。スキーマを当て、作品ページ用の種を蒔く。
 *
 * 作品を作るには GitHub の認可が要り、E2E では踏めない。しかし作品ページの
 * 表示・正典 URL への 302・キャッシュヘッダ・別オリジンでの実行は**作品が
 * 1 件も無いと確かめられない**。D1 と R2 に直に置いて、配信経路
 * (D1 のポインタ → R2 の中身) をそのまま踏ませる (ADR 0011)。
 *
 * ## `wrangler` を 1 件ずつ起こさない
 *
 * 以前は `wrangler d1 migrations apply` (ファイルごとに D1 を立て直す) と、置く物の数だけの
 * `wrangler r2 object put` を並べていた。どちらも 1 件に 0.3〜1.5 秒かかり、CI の 16 台が
 * それぞれ 1 分ずつ待っていた。
 *
 * - D1: まっさらなときだけ、全部のマイグレーションと種を 1 本の SQL にして
 *   `wrangler d1 execute` へ 1 度で渡す。記録の表 (`d1_migrations`) も同じ形で残す
 * - R2: `getPlatformProxy` で 1 度だけ立てて、まとめて置く
 *
 * 本番と同じ `wrangler d1 migrations apply` で空から全部当たることは、CI の verify が見る。
 *
 * 使い方: `node ../../e2e/seed-state.ts .wrangler/e2e` (cwd は apps/web)
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { resolvePersistDir } from "./reset-persist.ts";

const here = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

const MIGRATIONS_DIR = here("../apps/web/migrations/");
const SEED_SQL = here("seed.sql");

/** 種のリビジョン。本物と同じ 16 進 40 桁 (e2e/seed.sql と合わせる)。 */
const SEED_REVISION = "e2e1111111111111111111111111111111111111";
const SEED_REVISION_PREV = "e2e0000000000000000000000000000000000000";

const CONTENT = "seed-content.json";
/** アセットを使う作品の中身 (Phase 3-3)。参照する実体は下の `BLOBS`。 */
const ASSET_CONTENT = "seed-content-assets.json";
/**
 * 旧版の中身 (Phase 4-1)。
 *
 * 履歴から過去の版を開く道 (`?rev=`) は、**写しが 2 世代ないと確かめられない**。
 * アセット側は同じ `cat.png` が別の実体を指すので、当時のマニフェストで解決されて
 * いるかが配信 URL の sha256 に出る。
 */
const CONTENT_PREV = "seed-content-prev.json";
const ASSET_CONTENT_PREV = "seed-content-assets-prev.json";

/**
 * 種の写し (R2)。gist_id は本物と同じ 16 進 32 桁で、`e2e/seed.sql` と揃える (#81)。
 * **どの ID がどの種かは seed.sql 冒頭の対応表で引く** — 末尾 1 桁だけが違う。
 */
const GISTS: readonly (readonly [string, string, string])[] = [
  // 公開
  ["e2e10000000000000000000000000001", SEED_REVISION, CONTENT],
  ["e2e10000000000000000000000000001", SEED_REVISION_PREV, CONTENT_PREV],
  // 限定公開
  ["e2e10000000000000000000000000002", SEED_REVISION, CONTENT],
  ["e2e10000000000000000000000000002", SEED_REVISION_PREV, CONTENT_PREV],
  // アセットを使う
  ["e2e10000000000000000000000000003", SEED_REVISION, ASSET_CONTENT],
  ["e2e10000000000000000000000000003", SEED_REVISION_PREV, ASSET_CONTENT_PREV],
  // 台帳を持たない作品 (Phase 4-1)。写しだけを置き、履歴は Cron に埋めさせる。
  ["e2e10000000000000000000000000004", SEED_REVISION, CONTENT],
  ["e2e10000000000000000000000000004", SEED_REVISION_PREV, CONTENT_PREV],
  // フォークの相手 (Phase 4-3)。偽 GitHub 側にも同じ中身を置いてあるので、
  // 作品ページで見たものがそのまま複製される。
  ["e2e10000000000000000000000000006", SEED_REVISION, CONTENT],
  ["e2e10000000000000000000000000007", SEED_REVISION, CONTENT],
  ["e2e10000000000000000000000000008", SEED_REVISION, ASSET_CONTENT],
  // 作者が GitHub 側で壊した作品 (#70)。**配信中の版はアセットを使わない方**で、
  // 偽 GitHub 側にだけ壊れたマニフェストの版がある。
  ["e2e10000000000000000000000000009", SEED_REVISION, CONTENT],
  // どの作品からも引けない Gist の写し (#169)。回収に消されることを見る。
  ["e2e1000000000000000000000000000a", SEED_REVISION, CONTENT],
];

/**
 * アセットの実体 (ADR 0014 の配信対象)。
 *
 * キーは中身の sha256 で、`e2e/fixtures/dot.png` と `e2e/seed-content-assets.json` の
 * マニフェストが同じ値を指す。ずれていないことは `assets.spec.ts` が実ファイルから
 * 計算し直して確かめる。
 *
 * 緑の方は**旧版だけが参照する実体** (Phase 4-1)。今の版から外れた実体が過去の版で
 * そのまま配られることを、配信 URL の sha256 で確かめる。
 */
const BLOBS: readonly (readonly [string, string])[] = [
  [
    "7c12c1f9323964065d6b659ec1fe67544707644bf1ce287b9b1c195250adfdfe",
    "dot.png",
  ],
  [
    "7d7e41d5f4c76f3e3fd8d8c0793726ed5d7d0e40d91207d94a95fd28dd1b5c91",
    "dot-green.png",
  ],
  // 外形監視が本番に置いている 1×1 の画像 (`e2e/monitoring.spec.ts`)
  [
    "8663ea37723367df90f2e5eb5bbc3b8c662713ab34829940578630604d508cc0",
    "monitor-probe.png",
  ],
];

/**
 * サムネイルの実体 (Phase 4-4 / ADR 0019)。フィードの新着カード (Phase 5) に
 * 絵が出ることを確かめる。キーは (sketchId, revision) で (#445)、seed.sql の
 * `thumbnail_revision` と組。絵は 1x1 の dot.png で足りる — 見るのは
 * 「配信ホストから絵が返ること」で、絵の中身ではない。
 */
const THUMBS: readonly string[] = ["E2EPublicSketch0"];

/** 置き先のバケット。名前は `apps/web/wrangler.jsonc` の `r2_buckets` と揃える。 */
export const BUCKETS = {
  CONTENT: "p5stage-content",
  BLOBS: "p5stage-assets",
} as const;
type Bucket = keyof typeof BUCKETS;

/** 種まきに使う口だけの型 (E2E の型検査は Workers の型を持たない)。 */
interface SeedBucket {
  put(
    key: string,
    value: Uint8Array,
    options: { httpMetadata: { contentType: string } }
  ): Promise<unknown>;
}

/** R2 に置く物。 */
export const SEED_OBJECTS: readonly {
  readonly bucket: Bucket;
  readonly key: string;
  readonly file: string;
  readonly contentType: string;
}[] = [
  ...GISTS.map(([gistId, revision, file]) => ({
    bucket: "CONTENT" as const,
    key: `gists/${gistId}/${revision}.json`,
    file: here(file),
    contentType: "application/json",
  })),
  ...BLOBS.map(([sha256, file]) => ({
    bucket: "BLOBS" as const,
    key: `blobs/${sha256}`,
    file: here(`fixtures/${file}`),
    contentType: "image/png",
  })),
  ...THUMBS.map((sketchId) => ({
    bucket: "CONTENT" as const,
    key: `thumbs/${sketchId}/${SEED_REVISION}.png`,
    file: here("fixtures/dot.png"),
    contentType: "image/png",
  })),
];

/**
 * 空の D1 に当てる SQL。マイグレーションを番号順に並べ、1 本ごとに `wrangler` と同じ記録を残す。
 * 記録の表の形は wrangler の `d1 migrations apply` が作るものと同じにする (立っているサーバの
 * 横から `migrations apply` しても、当て済みと分かる)。
 */
export function freshSchemaSql(dir: string = MIGRATIONS_DIR): string {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return [
    `CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`,
    ...names.flatMap((name) => [
      readFileSync(join(dir, name), "utf8"),
      `INSERT INTO d1_migrations (name) VALUES ('${name}');`,
    ]),
  ].join("\n");
}

function wrangler(args: readonly string[]): void {
  const { status, error } = spawnSync("npx", ["wrangler", ...args], {
    stdio: "inherit",
  });
  if (error) throw error;
  if (status !== 0) {
    throw new Error(`[seed-state] wrangler ${args.join(" ")} が落ちました`);
  }
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (dir === undefined) {
    console.error("usage: node e2e/seed-state.ts <persist-dir>");
    process.exit(1);
  }
  const persistTo = resolvePersistDir(process.cwd(), dir);
  const d1 = ["d1", "execute", "p5stage", "--local", "--persist-to", dir];
  const work = mkdtempSync(join(tmpdir(), "p5stage-e2e-seed-"));
  try {
    if (existsSync(join(persistTo, "v3/d1"))) {
      // 同じ worktree の別の実行が作った状態に相乗りするとき (`playwright.config.ts` の
      // `ownsE2eRun`)。足りない分だけを当てる。
      wrangler([
        ...["d1", "migrations", "apply", "p5stage", "--local"],
        ...["--persist-to", dir],
      ]);
      wrangler([...d1, `--file=${SEED_SQL}`]);
    } else {
      const sql = join(work, "state.sql");
      writeFileSync(
        sql,
        `${freshSchemaSql()}\n${readFileSync(SEED_SQL, "utf8")}`
      );
      wrangler([...d1, `--file=${sql}`]);
    }

    // バケットだけの設定で立てる。`apps/web/wrangler.jsonc` をそのまま渡すと、使わない
    // Durable Object まで立てて「クラスが無い」と警告が並ぶ。
    const config = join(work, "wrangler.json");
    writeFileSync(
      config,
      JSON.stringify({
        name: "p5stage-e2e-seed",
        r2_buckets: Object.entries(BUCKETS).map(([binding, bucket_name]) => ({
          binding,
          bucket_name,
        })),
      })
    );
    const { getPlatformProxy } = await import("wrangler");
    const { env, dispose } = await getPlatformProxy<Record<Bucket, SeedBucket>>(
      { configPath: config, persist: { path: join(persistTo, "v3") } }
    );
    try {
      for (const { bucket, key, file, contentType } of SEED_OBJECTS) {
        await env[bucket].put(key, readFileSync(file), {
          httpMetadata: { contentType },
        });
      }
    } finally {
      await dispose();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`[seed-state] D1 と R2 を用意しました: ${dir}`);
}
