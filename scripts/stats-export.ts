/**
 * 研究用の統計の、確定した 1 か月分を公表できる CSV にして標準出力へ書く
 * (`npm run stats:export -- --month 2027-01 > stats-2027-01.csv`。#829 / ADR 0126 決定 7)。
 *
 * - 確定していない月 (月が明けて 2 日たっていない月) は断る
 * - 少数の区分は統合し、総数との差から逆算できる区分を残さない (`publishableRows`)。
 *   統合の閾値は `--min` で上げられるが、既定 (10) より下げられない
 * - 読むのは研究用の D1 `p5stage-stats` だけ。本体の Worker はこの D1 を持たない。読むには
 *   Cloudflare の資格情報 (`wrangler login`、または D1 の読み取りだけを許した API トークンを
 *   `CLOUDFLARE_API_TOKEN` に) が要る。手順は docs/operations.md
 * - `--local` で手元の `wrangler dev` (apps/stats) の D1 を読む (動作の確認用)
 *
 * `npm run stats:export -- --log <フォルダ>` は、ログイン中の人の操作の記録を手元のフォルダとそろえる
 * (#1344 / ADR 0815)。中身は scripts/stats-log.ts。
 *
 * 月次の決まりの本体は apps/stats/src/report.ts にあり、単体テストはそちらで見る。
 * Node で直接動かす (型注釈は実行時に落とされる)。
 */

import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MIN_PUBLISHED_COUNT,
  d1Rows,
  exportSql,
  isConfirmed,
  isMonth,
  parseD1Json,
  publishableRows,
  toCsv,
} from "../apps/stats/src/report.ts";
import { syncLog } from "./stats-log.ts";

const STATS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "apps",
  "stats"
);

/** 操作の記録は 1 回の読み出しが大きい (1 訪問 5,000 件まで)。 */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

type Options =
  | { readonly month: string; readonly min: number; readonly local: boolean }
  | { readonly log: string; readonly local: boolean };

function fail(message: string): never {
  process.stderr.write(`stats:export: ${message}\n`);
  process.exit(1);
}

function parseOptions(argv: readonly string[]): Options {
  let month: string | undefined;
  let log: string | undefined;
  let min: number | undefined;
  let local = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--month") month = argv[++i];
    else if (arg === "--min") min = Number(argv[++i]);
    else if (arg === "--log") log = argv[++i] ?? "";
    else if (arg === "--local") local = true;
    else fail(`知らない引数: ${arg}`);
  }
  if (log !== undefined) {
    if (month !== undefined || min !== undefined) {
      fail("--log は --month・--min と一緒に使えない");
    }
    if (log === "" || log.startsWith("--")) fail("--log <フォルダ> を指定する");
    return { log, local };
  }
  if (month === undefined || !isMonth(month)) {
    fail("--month YYYY-MM か --log <フォルダ> を指定する");
  }
  min ??= MIN_PUBLISHED_COUNT;
  if (!Number.isInteger(min) || min < MIN_PUBLISHED_COUNT) {
    fail(`--min は ${MIN_PUBLISHED_COUNT} 以上の整数`);
  }
  return { month, min, local };
}

const options = parseOptions(process.argv.slice(2));

function queryD1(sql: string): string {
  return execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      "p5stage-stats",
      options.local ? "--local" : "--remote",
      "--json",
      "--command",
      sql,
    ],
    {
      cwd: STATS,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: MAX_OUTPUT_BYTES,
    }
  );
}

if ("log" in options) {
  // npm はリポジトリの直下で動かすので、相対のフォルダは打った場所から数える。
  const dir = resolve(process.env.INIT_CWD ?? process.cwd(), options.log);
  const { added, removed } = syncLog(
    dir,
    options.local ? "local" : "remote",
    (sql) => d1Rows(queryD1(sql))
  );
  process.stderr.write(
    `stats:export: ${dir} に ${added} 訪問を足し、${removed} 訪問を消した\n`
  );
} else {
  if (!isConfirmed(options.month, new Date())) {
    fail(
      `${options.month} はまだ確定していない (月が明けて 2 日たってから出す)`
    );
  }
  process.stdout.write(
    toCsv(
      publishableRows(
        parseD1Json(queryD1(exportSql(options.month))),
        options.min
      )
    )
  );
}
