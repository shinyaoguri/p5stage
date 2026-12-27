/**
 * 研究用の統計の確定・保持・公表の決まり (#829 / ADR 0126 決定 7)。
 *
 * - **確定**: 月 (JST) が明けてから `CONFIRM_MARGIN_MS` たった月だけを確定とし、CSV に出す。
 *   受け口は受けた時刻で月を決めるので、月が明けた後に前の月の累計が増えるのは、届きかけの
 *   送信と書き出しのアラームの再実行だけ。どちらも余白の間に済む
 * - **集計元の片付け**: 月ごとの Durable Object は、月が明けて `FINALIZE_MARGIN_MS` たったら
 *   最後の書き出しをしてから自分の累計を消す (確定より前に済ませる)
 * - **保持**: 月次の件数は期限を定めず残す (ADR 0815 決定 6)
 * - **公表**: 少数の区分は統合し、総数との差から逆算できる区分を残さない (`publishableRows`)
 *
 * 受け口の Worker と、手元で動かす書き出しのスクリプト (`scripts/stats-export.ts`) の両方が
 * 読むので、Workers の型にも他のファイルにも依らない純ロジックだけを置く。
 */

/** 月が明けてから、月ごとの Durable Object が累計を消すまでの余白。 */
export const FINALIZE_MARGIN_MS = 24 * 60 * 60 * 1000;

/** 月が明けてから、その月を確定とみなすまでの余白 (集計元の片付けより後)。 */
export const CONFIRM_MARGIN_MS = 2 * 24 * 60 * 60 * 1000;

/** 公表する区分の最小の件数。これに満たない区分は統合するか公表しない。 */
export const MIN_PUBLISHED_COUNT = 10;

/** 統合した区分の名前。どの軸の区分の値 (国コード・地方・OS・端末) とも重ならない。 */
export const MERGED_BUCKET = "merged";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** `YYYY-MM` の形の月か。 */
export function isMonth(value: string): boolean {
  return MONTH_PATTERN.test(value);
}

function parseMonth(month: string): [number, number] {
  const match = MONTH_PATTERN.exec(month);
  if (!match) throw new Error(`月は YYYY-MM で指定する: ${month}`);
  return [Number(match[1]), Number(match[2])];
}

/** 月を `months` だけずらす (負の値で前へ)。 */
export function addMonths(month: string, months: number): string {
  const [year, mon] = parseMonth(month);
  const index = year * 12 + (mon - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}`;
}

/** JST の月が明ける瞬間 (次の月の 1 日 0 時 JST) の UTC のミリ秒。 */
export function monthEndMs(month: string): number {
  const [year, mon] = parseMonth(addMonths(month, 1));
  return Date.UTC(year, mon - 1, 1) - JST_OFFSET_MS;
}

/** 確定した月か。 */
export function isConfirmed(month: string, now: Date): boolean {
  return now.getTime() >= monthEndMs(month) + CONFIRM_MARGIN_MS;
}

/** 月ごとの Durable Object が書き出しの後にすること。 */
export type TallyStep =
  { readonly kind: "delete" } | { readonly kind: "wait"; readonly at: number };

/**
 * 書き出しの後の次の段取り。月が明けて余白を過ぎていれば累計を消し、まだなら片付けの時刻に
 * アラームを張り直す (加算が止まっても、片付けのアラームが 1 つ残る)。
 */
export function nextTallyStep(month: string, now: Date): TallyStep {
  const finalizeAt = monthEndMs(month) + FINALIZE_MARGIN_MS;
  return now.getTime() >= finalizeAt
    ? { kind: "delete" }
    : { kind: "wait", at: finalizeAt };
}

/** 書き出す 1 行。 */
export interface ReportRow {
  readonly month_jst: string;
  readonly metric_version: number;
  readonly metric: string;
  readonly dimension: string;
  readonly bucket: string;
  readonly count: number;
}

function groupKey(row: ReportRow): string {
  return [row.month_jst, row.metric_version, row.metric, row.dimension].join(
    "\u0000"
  );
}

function compareRows(a: ReportRow, b: ReportRow): number {
  const order =
    a.month_jst.localeCompare(b.month_jst) ||
    a.metric.localeCompare(b.metric) ||
    a.dimension.localeCompare(b.dimension) ||
    a.metric_version - b.metric_version;
  if (order !== 0) return order;
  // 区分の中では件数の多い順。統合した区分は末尾に置く。
  if (a.bucket === MERGED_BUCKET) return 1;
  if (b.bucket === MERGED_BUCKET) return -1;
  return b.count - a.count || a.bucket.localeCompare(b.bucket);
}

/**
 * 公表できる形にする (ADR 0126 決定 7)。軸 (月 × 版 × 計測 × 軸) ごとに:
 *
 * 1. `min` に満たない区分を `merged` にまとめる
 * 2. まとめた合計が `min` に満たないときは、残りの区分を小さい順に足していく。少数の区分が
 *    1 つだけのときもこれに当たり、次に小さい区分を巻き込む (1 つだけを `merged` と呼び替えても、
 *    総数との差でその区分の件数が分かってしまうため)
 * 3. 軸の区分を全部まとめても `min` に満たなければ、その軸は公表しない (行を出さない)
 *
 * `total` (総数) の軸は区分が 1 つなので、`min` に満たなければ出さない。総数を出さない月は、
 * 同じ計測のどの軸の合計も `min` に満たないので、他の軸も出ない。
 */
export function suppressSmallCells(
  rows: readonly ReportRow[],
  min: number = MIN_PUBLISHED_COUNT
): ReportRow[] {
  const groups = new Map<string, ReportRow[]>();
  for (const row of rows) {
    if (row.count <= 0) continue;
    const key = groupKey(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const published: ReportRow[] = [];
  for (const group of groups.values()) {
    const ascending = [...group].sort(
      (a, b) => a.count - b.count || a.bucket.localeCompare(b.bucket)
    );
    let mergedCount = 0;
    let mergedSize = 0;
    for (const next of ascending) {
      // まとめた区分はどれも min に満たないので、合計が min 以上なら必ず 2 つ以上を含む。
      const mustMerge =
        next.count < min || (mergedSize > 0 && mergedCount < min);
      if (!mustMerge) break;
      mergedCount += next.count;
      mergedSize += 1;
    }
    if (mergedSize > 0 && mergedCount < min) {
      // 全部をまとめても足りない (区分が 1 つしかない軸を含む)。この軸は出さない。
      continue;
    }
    published.push(...ascending.slice(mergedSize));
    const [first] = ascending;
    if (mergedSize > 0 && first) {
      published.push({ ...first, bucket: MERGED_BUCKET, count: mergedCount });
    }
  }
  return published.sort(compareRows);
}

/** 操作の状態の区分 (`code` / `revision` の値) の並び。 */
const PAGE_ACTIONS = ["code", "revision"] as const;

/** 件数の表。行 (特徴の値) ごとに、操作と状態の件数を持つ。 */
type Cells = Map<string, number>;

function addTo(cells: Cells, key: string, count: number): void {
  cells.set(key, (cells.get(key) ?? 0) + count);
}

function sum(cells: Cells): number {
  return [...cells.values()].reduce((total, count) => total + count, 0);
}

function hasSmall(cells: Cells, min: number): boolean {
  return [...cells.values()].some((count) => count > 0 && count < min);
}

/** 特徴の値を、どの操作のどの状態でも少数にならないまとまりにする。できなければ `null`。 */
function mergeValues(
  values: ReadonlyMap<string, Cells>,
  min: number
): Map<string, Cells> | null {
  const kept = new Map(values);
  const merged: Cells = new Map();
  const absorb = (value: string): void => {
    for (const [key, count] of kept.get(value) ?? []) addTo(merged, key, count);
    kept.delete(value);
  };
  for (const [value, cells] of values) if (hasSmall(cells, min)) absorb(value);
  while (hasSmall(merged, min)) {
    const [next] = [...kept].sort(([, a], [, b]) => sum(a) - sum(b));
    if (next === undefined) return null;
    absorb(next[0]);
  }
  if (merged.size > 0) kept.set(MERGED_BUCKET, merged);
  return kept;
}

/**
 * 1 つの月・版・計測の、ページ表示の要約 (`page.*`) を公表できる形にする (#1342)。
 *
 * 特徴 × 操作の表は、特徴の値ごとの合計も操作の状態ごとの合計も、ほかの表と共通になる。表ごとに
 * 少数の区分をまとめると、合計との差から元の件数が分かってしまう。そこで:
 *
 * - 状態ごとの合計に少数がある操作は、どの表にも出さない
 * - 特徴の値は、残した操作の全部の状態で少数が無くなるまでまとめ、同じまとめ方をその特徴の全部の表に使う
 * - コードと過去の版の組み合わせ (`actions`) は、少数が 1 つでもあれば出さない (それぞれの合計は出す)
 */
function publishPages(rows: readonly ReportRow[], min: number): ReportRow[] {
  const [first] = rows;
  if (first === undefined) return [];
  const row = (dimension: string, bucket: string, count: number) => ({
    ...first,
    dimension,
    bucket,
    count,
  });
  const joint = rows.filter(({ dimension }) => dimension === "actions");
  const actions = PAGE_ACTIONS.map((action, at) => {
    const totals: Cells = new Map();
    for (const { bucket, count } of joint) {
      addTo(totals, bucket.split("/")[at] ?? "", count);
    }
    return { action, totals };
  }).filter(({ totals }) => totals.size > 0 && !hasSmall(totals, min));

  const published: ReportRow[] = [];
  if (joint.every(({ count }) => count >= min)) published.push(...joint);
  for (const { action, totals } of actions) {
    for (const [state, count] of totals) {
      published.push(row(action, state, count));
    }
  }

  const features = new Map<string, Map<string, Cells>>();
  for (const { dimension, bucket, count } of rows) {
    const [, feature, action] = dimension.split(".");
    if (feature === undefined || !dimension.startsWith("feature.")) continue;
    if (!actions.some((kept) => kept.action === action)) continue;
    const [value = "", state = ""] = bucket.split("/");
    const values = features.get(feature) ?? new Map<string, Cells>();
    features.set(feature, values);
    const cells: Cells = values.get(value) ?? new Map<string, number>();
    values.set(value, cells);
    addTo(cells, `${action}/${state}`, count);
  }
  for (const [feature, values] of features) {
    for (const [value, cells] of mergeValues(values, min) ?? []) {
      for (const [key, count] of cells) {
        const [action, state] = key.split("/");
        published.push(
          row(`feature.${feature}.${action}`, `${value}/${state}`, count)
        );
      }
    }
  }
  return published;
}

/** 公表できる CSV の行。計測ごとの決まりに従って、少数の区分を残さない。 */
export function publishableRows(
  rows: readonly ReportRow[],
  min: number = MIN_PUBLISHED_COUNT
): ReportRow[] {
  const linked = ({ metric, dimension }: ReportRow) =>
    metric.startsWith("page.") &&
    (dimension === "actions" || dimension.startsWith("feature."));
  const pages = new Map<string, ReportRow[]>();
  for (const row of rows) {
    if (!linked(row) || row.count <= 0) continue;
    const key = [row.month_jst, row.metric_version, row.metric].join("\u0000");
    pages.set(key, [...(pages.get(key) ?? []), row]);
  }
  return [
    ...suppressSmallCells(
      rows.filter((row) => !linked(row)),
      min
    ),
    ...[...pages.values()].flatMap((group) => publishPages(group, min)),
  ].sort(compareRows);
}

const CSV_COLUMNS = [
  "month_jst",
  "metric_version",
  "metric",
  "dimension",
  "bucket",
  "count",
] as const satisfies readonly (keyof ReportRow)[];

function csvField(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** CSV (見出し行つき、改行は CRLF — RFC 4180)。 */
export function toCsv(rows: readonly ReportRow[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(CSV_COLUMNS.map((column) => csvField(row[column])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** 確定した 1 か月分の累計を読む文。月は `isMonth` で確かめてから渡す。 */
export function exportSql(month: string): string {
  if (!isMonth(month)) throw new Error(`月は YYYY-MM で指定する: ${month}`);
  return `SELECT month_jst, metric_version, metric, dimension, bucket, count FROM stats_counts WHERE month_jst = '${month}'`;
}

/** `wrangler d1 execute --json` の出力から行を取り出す。形が違えば投げる。 */
export function d1Rows(output: string): unknown[] {
  const parsed: unknown = JSON.parse(output);
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((result) => {
    const { success, results } = (result ?? {}) as Record<string, unknown>;
    if (success !== true || !Array.isArray(results)) {
      throw new Error("wrangler d1 execute の出力の形が想定と違う");
    }
    return results as unknown[];
  });
}

/** 月次の件数の行として読む。形が違えば投げる。 */
export function parseD1Json(output: string): ReportRow[] {
  return d1Rows(output).map(toReportRow);
}

function toReportRow(value: unknown): ReportRow {
  const row = value as Record<string, unknown>;
  const { month_jst, metric_version, metric, dimension, bucket, count } = row;
  if (
    typeof month_jst !== "string" ||
    !isMonth(month_jst) ||
    typeof metric_version !== "number" ||
    typeof metric !== "string" ||
    typeof dimension !== "string" ||
    typeof bucket !== "string" ||
    typeof count !== "number" ||
    !Number.isInteger(count)
  ) {
    throw new Error("stats_counts の行の形が想定と違う");
  }
  return { month_jst, metric_version, metric, dimension, bucket, count };
}
