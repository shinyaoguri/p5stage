/**
 * ログイン中の人の操作の記録を、手元のフォルダへ写す (#1344 / ADR 0815)。
 * `npm run stats:export -- --log <フォルダ>` が呼ぶ。決まりの本体は apps/stats/src/log-export.ts。
 *
 * フォルダには、訪問の始まった日 (JST) ごとの JSON Lines を置く。1 行が 1 つの訪問。
 * 2 度目からは、増えた訪問だけを読んで足し、研究用の D1 から消えた訪問 (本人が消した・保持の期限を
 * 過ぎた) を手元からも消す。どこまで写したかはファイルそのものから分かるので、別の控えは持たない。
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  EVENTS_BATCH,
  VISIT_PAGE,
  eventsSql,
  toLine,
  toLogVisit,
  visitOfLine,
  visitsSql,
  type LogEventRow,
  type LogVisit,
} from "../apps/stats/src/log-export.ts";

/** どちらの D1 と写したフォルダか。取り違えると、写した記録を全部消してしまう。 */
export type Source = "local" | "remote";
const SOURCE_FILE = "source.txt";

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/** 研究用の D1 に文を流し、行を返す。 */
export type Query = (sql: string) => readonly unknown[];

function readLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/** 途中で止まっても半端なファイルを残さない。空になったら消す。 */
function writeLines(path: string, lines: readonly string[]): void {
  if (lines.length === 0) {
    rmSync(path, { force: true });
    return;
  }
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${lines.join("\n")}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function closedVisits(query: Query): Map<string, LogVisit> {
  const visits = new Map<string, LogVisit>();
  let after: string | null = null;
  for (;;) {
    const page: LogVisit[] = query(visitsSql(after)).map(toLogVisit);
    for (const visit of page) visits.set(visit.visit_id, visit);
    if (page.length < VISIT_PAGE) return visits;
    after = page.at(-1)?.visit_id ?? null;
  }
}

function assertSource(dir: string, source: Source): void {
  const path = join(dir, SOURCE_FILE);
  if (existsSync(path)) {
    const known = readFileSync(path, "utf8").trim();
    if (known !== source) {
      throw new Error(`${dir} は ${known} の D1 を写したフォルダ`);
    }
    return;
  }
  if (readdirSync(dir).length > 0) {
    throw new Error(`${dir} は空でなく、操作の記録を写したフォルダでもない`);
  }
  writeFileSync(path, `${source}\n`);
}

/** 手元のフォルダを、研究用の D1 の閉じた訪問とそろえる。 */
export function syncLog(
  dir: string,
  source: Source,
  query: Query
): { readonly added: number; readonly removed: number } {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertSource(dir, source);
  const remote = closedVisits(query);

  // 消すのが先。足す途中で止まっても、消した記録は残らない。
  const local = new Set<string>();
  let removed = 0;
  for (const file of readdirSync(dir).filter((name) => DAY_FILE.test(name))) {
    const lines = readLines(join(dir, file));
    const kept = lines.filter((line) => remote.has(visitOfLine(line)));
    for (const line of kept) local.add(visitOfLine(line));
    if (kept.length === lines.length) continue;
    removed += lines.length - kept.length;
    writeLines(join(dir, file), kept);
  }

  const missing = [...remote.values()].filter(
    (visit) => !local.has(visit.visit_id)
  );
  for (let at = 0; at < missing.length; at += EVENTS_BATCH) {
    const batch = missing.slice(at, at + EVENTS_BATCH);
    const events = Map.groupBy(
      query(eventsSql(batch.map((visit) => visit.visit_id))) as LogEventRow[],
      (event) => event.visit_id
    );
    for (const [day, visits] of Map.groupBy(batch, (visit) => visit.day_jst)) {
      const path = join(dir, `${day}.jsonl`);
      writeLines(path, [
        ...readLines(path),
        ...visits.map((visit) =>
          toLine(visit, events.get(visit.visit_id) ?? [])
        ),
      ]);
    }
  }
  return { added: missing.length, removed };
}
