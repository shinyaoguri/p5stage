/**
 * E2E 用の偽 Analytics Engine (#201 / ADR 0033 の「影響」)。
 *
 * 閲覧数は、作品ページの beacon → Analytics Engine (AE) → 日次 Cron が SQL API で数えて
 * D1 へ、という道を通る。ローカルの `wrangler dev` では **AE に書いた点は捨てられ**、
 * SQL API は本番のアカウントにしか無い。Cron が SQL API を叩くのは Worker の中なので、
 * GitHub と同じく宛先ごと差し替えて、ここが代わりに答える (ADR 0013)。
 *
 * 持つのは「テストが置いた点」と、それを集計の SQL のとおりに数える部分だけ。
 * 点を置くエンドポイントと SQL API は、偽 GitHub のサーバ (`fake-github/server.ts`) が同じ
 * ポートで開く (プロセスもポートも増やさない)。
 *
 * 本物に似せるのは**実装が実際に見ている形だけ**。
 *
 * - 範囲 (`timestamp >= toDateTime(a) AND timestamp < toDateTime(b)`) を守る。守らないと
 *   同じ点が集計する日の数だけ数えられ、日付の境界の誤りが見えなくなる
 * - 件数は `_sample_interval` の合計で、**数字の文字列**で返す (本物は 64 bit の整数を
 *   文字列で返すことがある)
 * - 範囲に点が無いと、空の結果ではなく 422 を返す (#955)。点が無ければ列の型が決まらない
 * - 読めない SQL は断る。実装が聞き方を変えたら、黙って空を返すのではなく落ちて気付ける
 *
 * サーバからは Node が直接読むので、型は実行時に落とせる書き方だけを使う。
 */

/**
 * 偽のアカウント ID と API トークン。`playwright.config.ts` が本体へ `--var` で渡し、
 * サーバが突き合わせる。実装が付け忘れたら分かるよう、素性の分かる値にする
 * (アカウント ID は本物と同じ 16 進 32 桁。形の違う値を実装は通さない)。
 */
export const FAKE_ACCOUNT_ID = "e2eacc00000000000000000000000001";
export const FAKE_ANALYTICS_TOKEN = "e2e-analytics-token";

/** SQL API のパス。本物と同じ。 */
export const FAKE_SQL_API_PATH = `/client/v4/accounts/${FAKE_ACCOUNT_ID}/analytics_engine/sql`;

/**
 * テストが点を置くエンドポイント (`PUT <ここ>/<作品 ID>`)。**その作品の点を丸ごと置き換える**ので、
 * 同じテストをやり直しても積み上がらない。本物には無い。
 */
export const FAKE_POINTS_PATH = "/__analytics/points";

/** AE に書かれた 1 点。 */
export interface FakePoint {
  /** index (作品 ID)。 */
  readonly sketchId: string;
  /** blob1 (重複を見分けるハッシュ)。 */
  readonly visitor: string;
  /** 書かれた時刻 (UNIX 秒)。 */
  readonly timestamp: number;
  /** この行が代表する点の数。間引かれていなければ 1。 */
  readonly sampleInterval: number;
}

/** 集計の SQL から読み取った条件。 */
export interface FakeQuery {
  readonly from: number;
  readonly to: number;
  readonly limit: number;
  readonly offset: number;
}

/**
 * 集計の SQL (`view-fold-plan.ts` の `buildViewQuery`) を読む。読めなければ `null`。
 *
 * SQL を解釈するのではなく、**決まった形の中の数字だけ**を取り出す。形が変わったら
 * 読めなくなり、テストが落ちる。
 */
export function parseViewQuery(sql: string): FakeQuery | null {
  const shape =
    /SUM\(_sample_interval\) AS events[\s\S]*COUNT\(\) AS points[\s\S]*COUNT\(DISTINCT blob1\) AS visitors[\s\S]*GROUP BY index1[\s\S]*ORDER BY index1/;
  if (!shape.test(sql)) return null;

  const from = /timestamp >= toDateTime\((\d+)\)/.exec(sql);
  const to = /timestamp < toDateTime\((\d+)\)/.exec(sql);
  const limit = /\bLIMIT (\d+)(?: OFFSET (\d+))?/.exec(sql);
  if (from === null || to === null || limit === null) return null;

  return {
    from: Number(from[1]),
    to: Number(to[1]),
    limit: Number(limit[1]),
    offset: limit[2] === undefined ? 0 : Number(limit[2]),
  };
}

/**
 * 点の数だけを数える SQL (`view-fold-plan.ts` の `buildPointCountQuery`) の範囲を読む。
 * 違う SQL なら `null`。
 */
export function parsePointCountQuery(
  sql: string
): Pick<FakeQuery, "from" | "to"> | null {
  const match =
    /^SELECT COUNT\(\) AS points\s+FROM \w+\s+WHERE timestamp >= toDateTime\((\d+)\)\s+AND timestamp < toDateTime\((\d+)\)\s+FORMAT JSON$/.exec(
      sql.trim()
    );
  return match === null
    ? null
    : { from: Number(match[1]), to: Number(match[2]) };
}

/** 範囲の中の点の数。 */
export function countPoints(
  points: readonly FakePoint[],
  range: Pick<FakeQuery, "from" | "to">
): number {
  return points.filter(
    (point) => point.timestamp >= range.from && point.timestamp < range.to
  ).length;
}

/** 範囲に点が無いとき、index・blob を含む SQL に本物が 422 で返す本文 (#955)。 */
export const UNKNOWN_COLUMN_TYPE_BODY =
  'Input was invalid: unable to find type of column: "index1"';

/** `FORMAT JSON` の応答の形。 */
export interface FakeQueryResult {
  readonly meta: readonly { readonly name: string; readonly type: string }[];
  readonly data: readonly Record<string, string>[];
  readonly rows: number;
}

/** 置いてある点を、集計の SQL のとおりに作品ごとに数える。 */
export function runViewQuery(
  points: readonly FakePoint[],
  query: FakeQuery
): FakeQueryResult {
  const groups = new Map<
    string,
    { events: number; points: number; visitors: Set<string> }
  >();
  for (const point of points) {
    if (point.timestamp < query.from || point.timestamp >= query.to) continue;
    const group = groups.get(point.sketchId) ?? {
      events: 0,
      points: 0,
      visitors: new Set<string>(),
    };
    group.events += point.sampleInterval;
    group.points += 1;
    group.visitors.add(point.visitor);
    groups.set(point.sketchId, group);
  }

  const data = [...groups]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .slice(query.offset, query.offset + query.limit)
    .map(([sketchId, group]) => ({
      sketch_id: sketchId,
      events: String(group.events),
      points: String(group.points),
      visitors: String(group.visitors.size),
    }));

  return {
    meta: [
      { name: "sketch_id", type: "String" },
      { name: "events", type: "UInt64" },
      { name: "points", type: "UInt64" },
      { name: "visitors", type: "UInt64" },
    ],
    data,
    rows: data.length,
  };
}

/**
 * テストが送ってきた点を読む。読めないものが 1 つでもあれば `null`。
 *
 * 受け取るのは `{ points: [{ visitor, timestamp, sampleInterval? }] }`。作品 ID は
 * 口のパスで決まるので、本文には入れない。
 */
export function readFakePoints(
  sketchId: string,
  body: unknown
): FakePoint[] | null {
  const source = (body as { points?: unknown } | null)?.points;
  if (!Array.isArray(source)) return null;

  const points: FakePoint[] = [];
  for (const entry of source as unknown[]) {
    const point = entry as {
      visitor?: unknown;
      timestamp?: unknown;
      sampleInterval?: unknown;
    } | null;
    const sampleInterval = point?.sampleInterval ?? 1;
    if (
      typeof point?.visitor !== "string" ||
      typeof point.timestamp !== "number" ||
      !Number.isSafeInteger(point.timestamp) ||
      typeof sampleInterval !== "number" ||
      !Number.isSafeInteger(sampleInterval) ||
      sampleInterval < 1
    ) {
      return null;
    }
    points.push({
      sketchId,
      visitor: point.visitor,
      timestamp: point.timestamp,
      sampleInterval,
    });
  }
  return points;
}
