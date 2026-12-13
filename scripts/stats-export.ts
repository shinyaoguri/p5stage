/**
 * 研究用の統計の、確定した 1 か月分を公表できる CSV にして標準出力へ書く
 * (`npm run stats:export -- --month 2027-01 > stats-2027-01.csv`。#829 / ADR 0126 決定 7)。
 *
 * - 確定していない月 (月が明けて 2 日たっていない月) は断る
 * - 少数の区分は統合し、総数との差から逆算できる区分を残さない (`suppressSmallCells`)。
 *   統合の閾値は `--min` で上げられるが、既定 (10) より下げられない
 * - 読むのは研究用の D1 `p5stage-stats` だけ。本体の Worker はこの D1 を持たない。読むには
 *   Cloudflare の資格情報 (`wrangler login`、または D1 の読み取りだけを許した API トークンを
 *   `CLOUDFLARE_API_TOKEN` に) が要る。手順は docs/operations.md
 * - `--local` で手元の `wrangler dev` (apps/stats) の D1 を読む (動作の確認用)
 *
 * 決まりの本体は apps/stats/src/report.ts にあり、単体テストはそちらで見る。
 * Node で直接動かす (型注釈は実行時に落とされる)。
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MIN_PUBLISHED_COUNT,
  exportSql,
  isConfirmed,
  isMonth,
  parseD1Json,
  suppressSmallCells,
  toCsv,
} from "../apps/stats/src/report.ts";

const STATS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "apps",
  "stats"
);

interface Options {
  readonly month: string;
  readonly min: number;
  readonly local: boolean;
}

function fail(message: string): never {
  process.stderr.write(`stats:export: ${message}\n`);
  process.exit(1);
}

function parseOptions(argv: readonly string[]): Options {
  let month: string | undefined;
  let min = MIN_PUBLISHED_COUNT;
  let local = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--month") month = argv[++i];
    else if (arg === "--min") min = Number(argv[++i]);
    else if (arg === "--local") local = true;
    else fail(`知らない引数: ${arg}`);
  }
  if (month === undefined || !isMonth(month)) {
    fail("--month YYYY-MM を指定する");
  }
  if (!Number.isInteger(min) || min < MIN_PUBLISHED_COUNT) {
    fail(`--min は ${MIN_PUBLISHED_COUNT} 以上の整数`);
  }
  return { month, min, local };
}

const options = parseOptions(process.argv.slice(2));
if (!isConfirmed(options.month, new Date())) {
  fail(`${options.month} はまだ確定していない (月が明けて 2 日たってから出す)`);
}

const output = execFileSync(
  "npx",
  [
    "wrangler",
    "d1",
    "execute",
    "p5stage-stats",
    options.local ? "--local" : "--remote",
    "--json",
    "--command",
    exportSql(options.month),
  ],
  { cwd: STATS, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
);

process.stdout.write(
  toCsv(suppressSmallCells(parseD1Json(output), options.min))
);
