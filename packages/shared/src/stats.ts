/**
 * 研究用の統計の計測定義 (#815 / #824 / ADR 0126)。
 *
 * 作品ページ (送る側) と受け口の Worker (`apps/stats`) が同じ定義を使う。送るのは
 * **計測定義の版と、どの計測か、あらかじめ決めた値だけ**で、識別子・URL・時刻・作品の ID は送らない
 * (ADR 0126 決定 5)。1 件の送信は常に +1 で、増分を指定させない。
 *
 * 計測を足す・意味を変えるときは `STATS_SPEC_VERSION` を上げ、プライバシーポリシーで
 * 告知してから有効にする (ADR 0126 決定 3)。文言の改訂では上げない。有効にする前の直しでも上げない。
 */

import {
  RESEARCH_LOG_EVENTS,
  parseChoices,
  type Choices,
} from "./research-log";

/** 計測定義の版。受け口は今の版以外を断る。 */
export const STATS_SPEC_VERSION = 1;

/**
 * 計測の種類。
 *
 * - `view`: 作品が前面で連続 5 秒動いた表示 (環境の分布の分母)
 * - `page`: 作品ページを離れるときの、その表示の要約 (`STATS_PAGE_FIELDS`)
 * - `code` / `revision` / `editor`: コードを開く・過去の版を選ぶ・エディタを開く。
 *   `available` はその操作ができた表示、`used` はその表示での最初の明示操作
 */
export const STATS_METRICS = [
  "view",
  "page",
  "code",
  "revision",
  "editor",
] as const;
export type StatsMetric = (typeof STATS_METRICS)[number];

/** 制作過程の計測の段階。`view` と `page` には付けない。 */
export const STATS_STAGES = ["available", "used"] as const;
export type StatsStage = (typeof STATS_STAGES)[number];

/** 操作ができなかった・できたがしなかった・自分でした。 */
const DONE = ["unavailable", "unused", "used"] as const;

/** 見えていた秒数の区間 (下限)。一度も見えなければ `none`。 */
export const STATS_SECONDS = [0, 3, 5, 10, 20, 30, 60, 120, 300, 600] as const;
const SECONDS = [
  "none",
  "0",
  "3",
  "5",
  "10",
  "20",
  "30",
  "60",
  "120",
  "300",
  "600",
] as const satisfies readonly ("none" | `${(typeof STATS_SECONDS)[number]}`)[];

const { lines, files, renderer, assets, history, origin, live } =
  RESEARCH_LOG_EVENTS.open;

/** 作品の特徴。受け口は特徴 1 つと操作 1 つの掛け合わせだけを数える (ADR 0815 決定 2)。 */
export const STATS_FEATURES = {
  lines,
  files,
  renderer,
  assets,
  history,
  origin,
  live,
} as const;

/**
 * 1 つのページ表示の要約 (#1342 / ADR 0815 決定 2)。判定はブラウザの中で終え、決めた値だけを送る。
 *
 * - `entry`: 通常の URL (`plain`) か、`?view=` 付き (`linked`) か
 * - `code` / `revision`: コードを自分で出したか / 過去の版を自分で選んだか
 * - `moves`: 隣り合う操作の順。同じ順を何度くり返しても 1 回とする
 * - `work` / `sourceCode` / `past` / `any`: 作品・コード・過去の版・どれかが見えていた秒数
 */
export const STATS_PAGE_FIELDS = {
  entry: RESEARCH_LOG_EVENTS.open.entry,
  code: DONE,
  revision: DONE,
  moves: ["none", "code-revision", "revision-code", "both"],
  work: SECONDS,
  sourceCode: SECONDS,
  past: SECONDS,
  any: SECONDS,
  ...STATS_FEATURES,
} as const;

export type StatsPage = Choices<typeof STATS_PAGE_FIELDS>;

/** 受け口が受け取る 1 件。 */
export type StatsEvent =
  | {
      readonly v: typeof STATS_SPEC_VERSION;
      readonly m: "page";
      readonly s: StatsPage;
    }
  | { readonly v: typeof STATS_SPEC_VERSION; readonly m: "view" }
  | {
      readonly v: typeof STATS_SPEC_VERSION;
      readonly m: Exclude<StatsMetric, "view" | "page">;
      readonly e: StatsStage;
    };

/** 受け口が受ける本文の上限 (バイト)。いちばん長い `page` で 300 バイトほど。 */
export const STATS_MAX_BODY_BYTES = 512;

/** 受け口のパス。クエリは付けない。 */
export const STATS_EVENT_PATH = "/v1/events";

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown
): value is T {
  return (
    typeof value === "string" && (values as readonly string[]).includes(value)
  );
}

/**
 * 本文 (JSON を解いた値) を検証する。許したキーと値だけから成るときに限り返し、
 * それ以外 (余分なキー・未知の値・版違い・増分の指定) は `null`。
 */
export function parseStatsEvent(body: unknown): StatsEvent | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (record.v !== STATS_SPEC_VERSION) return null;
  if (!isOneOf(STATS_METRICS, record.m)) return null;
  const keys = Object.keys(record).sort().join(",");
  if (record.m === "view") {
    return keys === "m,v" ? { v: STATS_SPEC_VERSION, m: "view" } : null;
  }
  if (record.m === "page") {
    const page = keys === "m,s,v" && parseChoices(STATS_PAGE_FIELDS, record.s);
    return page ? { v: STATS_SPEC_VERSION, m: "page", s: page } : null;
  }
  if (keys !== "e,m,v" || !isOneOf(STATS_STAGES, record.e)) return null;
  return { v: STATS_SPEC_VERSION, m: record.m, e: record.e };
}

/** 送る側が本文を作る (受け口の検証と同じ形にそろえる)。 */
export function statsEventBody(event: StatsEvent): string {
  return JSON.stringify(event);
}
