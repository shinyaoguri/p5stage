/**
 * ログイン中の人の操作の記録を、研究用に書き出す決まり (#1344 / ADR 0815 決定 3)。
 *
 * - 読むのは `log_visits` と `log_events` だけ。**利用者の ID と持ち主番号は、読む文にも出さない**。
 *   同じ人の別の訪問は、書き出した側では結び付かない
 * - 出すのは、もう操作の増えない訪問だけ (受け付けの期限が過ぎ、日次の Cron が閉じたもの)。
 *   一度出した訪問は変わらないので、次からは手元に無い訪問だけを読めばよい
 * - 本人が消した訪問・保持の期限を過ぎた訪問は、手元からも消す
 *
 * 手元で動かすスクリプト (`scripts/stats-log.ts`) が読むので、Workers の型には依らない。
 */

const VISIT_ID = /^[0-9a-f]{16}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 訪問の一覧を 1 回で読む数。 */
export const VISIT_PAGE = 5_000;
/** 操作を 1 回で読む訪問の数。 */
export const EVENTS_BATCH = 50;

/** 閉じた訪問。 */
export interface LogVisit {
  readonly visit_id: string;
  readonly day_jst: string;
}

export interface LogEventRow {
  readonly visit_id: string;
  readonly page_id: string;
  readonly seq: number;
  readonly tab_id: string;
  readonly log_version: number;
  readonly at_ms: number;
  readonly kind: string;
  readonly detail: string;
}

function assertVisitId(id: string): string {
  if (!VISIT_ID.test(id)) throw new Error("訪問の ID の形が想定と違う");
  return id;
}

/** 閉じた訪問を ID の順に読む文。`after` は前の頁の最後の ID。 */
export function visitsSql(after: string | null): string {
  const from = after === null ? "" : assertVisitId(after);
  return `SELECT visit_id, day_jst FROM log_visits WHERE open_until IS NULL AND visit_id > '${from}' ORDER BY visit_id LIMIT ${VISIT_PAGE}`;
}

/** 訪問の操作を読む文。 */
export function eventsSql(visits: readonly string[]): string {
  const ids = visits.map((id) => `'${assertVisitId(id)}'`).join(", ");
  return `SELECT visit_id, page_id, seq, tab_id, log_version, at_ms, kind, detail FROM log_events WHERE visit_id IN (${ids}) ORDER BY visit_id, page_id, seq`;
}

export function toLogVisit(value: unknown): LogVisit {
  const { visit_id, day_jst } = value as Record<string, unknown>;
  if (typeof visit_id !== "string" || typeof day_jst !== "string") {
    throw new Error("log_visits の行の形が想定と違う");
  }
  if (!DAY.test(day_jst)) throw new Error("log_visits の日の形が想定と違う");
  return { visit_id: assertVisitId(visit_id), day_jst };
}

/** 1 つの訪問を JSON Lines の 1 行にする。 */
export function toLine(
  visit: LogVisit,
  events: readonly LogEventRow[]
): string {
  return JSON.stringify({
    visit: visit.visit_id,
    day_jst: visit.day_jst,
    events: events.map((event) => ({
      tab: event.tab_id,
      page: event.page_id,
      seq: event.seq,
      at_ms: event.at_ms,
      version: event.log_version,
      kind: event.kind,
      values: JSON.parse(event.detail) as unknown,
    })),
  });
}

/** 書き出した行から、どの訪問かを読む。 */
export function visitOfLine(line: string): string {
  const { visit } = JSON.parse(line) as { visit?: unknown };
  if (typeof visit !== "string") {
    throw new Error("書き出したファイルの行の形が想定と違う");
  }
  return assertVisitId(visit);
}
