/**
 * 閲覧数を日次で D1 へ集計するときの匙加減 (#201 / ADR 0033 の決定 4)。
 *
 * D1 も Analytics Engine (AE) も触らない純ロジックだけを置く (`thumbnail-gc-plan.ts` と
 * 同じ切り方)。集計の本体 (`view-fold.ts`) は Cron からしか走らず、相手は本番の
 * アカウントにしか無い AE なので、「どの日を集計するか」「SQL API に何を聞くか」
 * 「返ってきたものをどう読むか」をここに出して単体テストで固定する。
 *
 * 1 日は **JST の日付**で切る (`views.ts` の `viewDayKey` と同じ境界)。
 */

import { loopbackOrigin } from "../http/loopback-origin";

import { isSketchId } from "./id";

/**
 * AE のデータセット名。`wrangler.jsonc` の `analytics_engine_datasets` と揃える
 * (SQL の `FROM` に書く名前がこれ)。ずれていないことは単体テストが見る。
 */
export const VIEW_DATASET = "p5stage_sketch_views";

/** Cloudflare の API。SQL API はこの下にある。 */
export const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com";

/**
 * 毎回集計し直す日数 (直近の、終わった日から数えて)。
 *
 * 集計した日を二度と見ない作りにすると、Cron が日付の変わり目をまたいで起きたときや、
 * AE に遅れて現れた点があったときに、その分が永久に抜ける。1 日の行は**置き換え**で
 * 書くので、集計し直しても数は二重にならない。費用は SQL API への問い合わせが
 * 1 日 1 回増えるだけ。
 */
export const REFOLD_DAYS = 2;

/**
 * 1 回の起動で集計する日数の上限。
 *
 * Cron が何日か止まっていた後や、秘密を入れる前に溜まった分を、数回の起動に分けて
 * 追い付く。1 日につき SQL API を 1 回以上叩くので、Workers Free の外向きの要求の
 * 上限 (1 起動 50 回) を同じ Cron のほかのジョブと分け合える数に留める。
 */
export const MAX_FOLD_DAYS = 7;

/**
 * さかのぼる日数の上限。AE のデータは 3 か月で消えるので、それより前を聞いても
 * 何も返らない。
 */
export const RETENTION_DAYS = 90;

/** SQL API の 1 回の問い合わせで受け取る作品の数。 */
export const QUERY_PAGE_SIZE = 5000;

/**
 * 1 回の起動で SQL API を叩く回数の上限。
 *
 * `QUERY_PAGE_SIZE` との積 (10 万作品) は、Workers Free で 1 日に書ける点の数
 * (10 万点) と同じ。つまり Free の枠では 1 日分がこの回数に必ず収まる。
 */
export const MAX_QUERIES_PER_RUN = 20;

const JST_OFFSET_SECONDS = 9 * 60 * 60;
const DAY_SECONDS = 24 * 60 * 60;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** その時刻が属する日の通し番号 (JST の 1970-01-01 を 0 とする)。 */
function dayNumberOf(now: number): number {
  return Math.floor((now / 1000 + JST_OFFSET_SECONDS) / DAY_SECONDS);
}

/** 通し番号を日付 (`YYYY-MM-DD`) に直す。 */
function dayKeyOf(dayNumber: number): string {
  return new Date(dayNumber * DAY_SECONDS * 1000).toISOString().slice(0, 10);
}

/** 日付 (`YYYY-MM-DD`) を通し番号に直す。実在しない日付・読めない値は `null`。 */
function dayNumberFromKey(day: string): number | null {
  if (!DAY_KEY.test(day)) return null;
  const millis = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(millis)) return null;
  const dayNumber = millis / (DAY_SECONDS * 1000);
  // `2026-02-31` のような日付は Date が次の月へ繰り上げる。文字列へ戻して元と
  // 一致するものだけ通す。
  return dayKeyOf(dayNumber) === day ? dayNumber : null;
}

/** 集計の進捗 (`gc_state`) として読める値か。 */
export function isDayKey(value: string): boolean {
  return dayNumberFromKey(value) !== null;
}

/**
 * この起動で集計する日を、古い方から並べる。
 *
 * - 集計するのは**終わった日だけ** (昨日まで)。今日の分は明日の起動が数える
 * - 進捗 (`lastFolded` — 最後まで集計した日) の翌日から続ける。ただし直近
 *   `REFOLD_DAYS` 日は進捗より前でも集計し直す
 * - 進捗が無い (初めて走る・読めない) ときは、1 回で集計できる分だけさかのぼる。秘密を
 *   入れる前に書かれた点を回収するため
 * - 1 回に集計するのは `MAX_FOLD_DAYS` 日まで。追い付いていなければ古い方から進める
 *   (進捗を飛ばさないため)
 */
export function planViewFold(lastFolded: string | null, now: number): string[] {
  const today = dayNumberOf(now);
  const yesterday = today - 1;
  const last = lastFolded === null ? null : dayNumberFromKey(lastFolded);

  const refoldFrom = yesterday - (REFOLD_DAYS - 1);
  const resumeFrom = last === null ? yesterday - (MAX_FOLD_DAYS - 1) : last + 1;
  const start = Math.max(
    Math.min(resumeFrom, refoldFrom),
    today - RETENTION_DAYS
  );
  const end = Math.min(yesterday, start + MAX_FOLD_DAYS - 1);

  const days: string[] = [];
  for (let day = start; day <= end; day += 1) days.push(dayKeyOf(day));
  return days;
}

/** 1 日の範囲 (UNIX 秒)。`from` 以上 `to` 未満。 */
export interface DayRange {
  readonly from: number;
  readonly to: number;
}

/** その日 (JST) の 0 時から翌日の 0 時まで。読めない日付は `null`。 */
export function dayRange(day: string): DayRange | null {
  const dayNumber = dayNumberFromKey(day);
  if (dayNumber === null) return null;
  const from = dayNumber * DAY_SECONDS - JST_OFFSET_SECONDS;
  return { from, to: from + DAY_SECONDS };
}

/**
 * その範囲の閲覧を作品ごとに数える SQL。
 *
 * - `events` — 書かれた点の数。**`COUNT()` ではなく `SUM(_sample_interval)`** で数える。
 *   AE は点の多い index を間引いて保存し、残した行に「何点を代表しているか」を持たせる
 * - `points` — 実際に残っている行の数。間引かれていなければ `events` と同じ
 * - `visitors` — 重複を見分けるハッシュ (`blob1` — `view-visitor.ts`) の種類数
 *
 * 範囲は UNIX 秒で渡す。日付の文字列やタイムゾーンの解釈を AE 側に預けない。
 *
 * 埋め込む値は**こちらで計算した整数だけ**。外から来た文字列を SQL に入れない。
 * 2 ページ目以降だけ `OFFSET` を付ける (1 ページで済む間は使わない)。
 */
export function buildViewQuery(
  range: DayRange,
  offset: number,
  limit: number
): string {
  for (const value of [range.from, range.to, offset, limit]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`SQL に埋められない値です: ${String(value)}`);
    }
  }
  return [
    "SELECT index1 AS sketch_id,",
    "       SUM(_sample_interval) AS events,",
    "       COUNT() AS points,",
    "       COUNT(DISTINCT blob1) AS visitors",
    `  FROM ${VIEW_DATASET}`,
    ` WHERE timestamp >= toDateTime(${range.from})`,
    `   AND timestamp < toDateTime(${range.to})`,
    " GROUP BY index1",
    " ORDER BY index1",
    offset === 0 ? ` LIMIT ${limit}` : ` LIMIT ${limit} OFFSET ${offset}`,
    " FORMAT JSON",
  ].join("\n");
}

/**
 * その範囲に点がいくつあるかだけを数える SQL。**点が書いた列 (index・blob) に触れない。**
 * 使いどころは `isUnknownColumnType`。
 */
export function buildPointCountQuery(range: DayRange): string {
  for (const value of [range.from, range.to]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`SQL に埋められない値です: ${String(value)}`);
    }
  }
  return [
    "SELECT COUNT() AS points",
    `  FROM ${VIEW_DATASET}`,
    ` WHERE timestamp >= toDateTime(${range.from})`,
    `   AND timestamp < toDateTime(${range.to})`,
    " FORMAT JSON",
  ].join("\n");
}

/**
 * 「列の型が分からない」という失敗か (#955)。
 *
 * AE は index・blob の型を、書かれた点から決めるとみられる。範囲に点が無い日は空の結果ではなく
 * この 422 が返る。SQL の誤りでも同じ文面になりうるので、これだけで「閲覧の無い日」とは
 * 決めず、`buildPointCountQuery` で点が無いことを確かめる。
 */
export function isUnknownColumnType(status: number, body: string): boolean {
  return status === 422 && body.includes("unable to find type of column");
}

/**
 * `buildPointCountQuery` の応答から点の数を読む。読めなければ `null`。
 * `GROUP BY` の無い集計なので、点が無くても 1 行返るのが本来。行ごと無い応答も 0 と読む。
 */
export function parsePointCount(body: unknown): number | null {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  if (data.length === 0) return 0;
  const [row] = data as unknown[];
  return readCount((row as Record<string, unknown> | null)?.points);
}

/**
 * SQL API の宛先を決める。差し替えが無効なら本物の Cloudflare。
 *
 * 差し替え (`ANALYTICS_TEST_ORIGIN`) は **E2E 専用**で、受け付けるのはループバック
 * だけ — API トークンを添えて叩く先なので、GitHub の宛先と同じ扱いにする (ADR 0013)。
 */
export function resolveSqlApiOrigin(
  override: string | null | undefined
): string {
  return loopbackOrigin(override) ?? CLOUDFLARE_API_ORIGIN;
}

/** アカウント ID の形 (16 進 32 桁)。URL のパスに入れるので、形の違う値を通さない。 */
export function isAccountId(value: string): boolean {
  return /^[0-9a-f]{32}$/i.test(value);
}

/** SQL API の URL。 */
export function sqlApiUrl(origin: string, accountId: string): string {
  return `${origin}/client/v4/accounts/${accountId}/analytics_engine/sql`;
}

/** SQL API が返した 1 行 (作品 1 件・1 日分)。 */
export interface ViewRow {
  readonly sketchId: string;
  readonly events: number;
  readonly points: number;
  readonly visitors: number;
}

export interface ViewRows {
  readonly rows: readonly ViewRow[];
  /** 応答に入っていた行の数 (読み飛ばした行を含む)。続きがあるかの判定に使う。 */
  readonly received: number;
}

/**
 * 件数を読む。AE (ClickHouse) の JSON は 64 bit の整数を**文字列で**返すことがあるので、
 * 数値と数字の文字列の両方を受ける。
 */
function readCount(value: unknown): number | null {
  const count =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+(\.\d+)?$/.test(value)
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(count) && count >= 0 ? count : null;
}

/**
 * SQL API の応答 (`FORMAT JSON`) を読む。形が違えば `null`。
 *
 * **読めない行が 1 つでもあれば全体を捨てる。** 一部だけ集計すると、欠けた数のまま
 * その日を集計したことになる。捨てておけば次の起動が同じ日をやり直す。
 *
 * 作品 ID の形をしていない index の行だけは読み飛ばす。beacon は形を確かめてから
 * 書くので現れないはずだが、現れても数える先の作品が無い。
 */
export function parseViewRows(body: unknown): ViewRows | null {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;

  const rows: ViewRow[] = [];
  for (const entry of data as unknown[]) {
    const source = entry as Record<string, unknown> | null;
    const sketchId = source?.sketch_id;
    const events = readCount(source?.events);
    const points = readCount(source?.points);
    const visitors = readCount(source?.visitors);
    if (
      typeof sketchId !== "string" ||
      events === null ||
      points === null ||
      visitors === null
    ) {
      return null;
    }
    if (!isSketchId(sketchId)) continue;
    rows.push({ sketchId, events, points, visitors });
  }
  return { rows, received: data.length };
}

/**
 * 1 行から、その日の閲覧数を出す。
 *
 * 数えたいのは「同じ人の重複をまとめた数」なので、基本は `visitors` (ハッシュの種類数)。
 * 間引かれていなければ (`events === points`) それがそのまま答えになる。
 *
 * 間引かれていると、残った行から数えた種類数は実際より少ない。**残った行 1 つが
 * 代表している点の数 (`events / points`) を掛けて戻す。** 重複の割合が間引きの前後で
 * 変わらないと見なした近似で、正確な数ではない — AE が正確に数えられるのは index の
 * 列だけで、ハッシュによる重複の除去はおおよその値として扱う決まり (決定 4)。
 */
export function estimateViews(row: ViewRow): number {
  if (row.points <= 0 || row.events <= 0) return 0;
  // 種類数が行の数を超えることは無い。0 (ハッシュが空) でも 1 人は見ている。
  const visitors = Math.min(Math.max(row.visitors, 1), row.points);
  return Math.max(1, Math.round((visitors * row.events) / row.points));
}

/** D1 へ集計する 1 件。 */
export interface DailyView {
  readonly id: string;
  readonly views: number;
}

/** SQL API の行を、D1 へ集計する形に直す。数が 0 の行は落とす。 */
export function toDailyViews(rows: readonly ViewRow[]): DailyView[] {
  // 同じ作品が 2 行に分かれて返ることは `GROUP BY` の上では無いが、ページの継ぎ目で
  // 重なっても二重に数えないよう、後から来た方で置き換える。
  const byId = new Map<string, number>();
  for (const row of rows) {
    const views = estimateViews(row);
    if (views > 0) byId.set(row.sketchId, views);
  }
  return [...byId].map(([id, views]) => ({ id, views }));
}
