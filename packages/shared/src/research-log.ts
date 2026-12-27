/**
 * 研究用の操作の記録の形 (#1340 / ADR 0815)。
 *
 * ログイン中の人の作品ページが本体の API に送り、本体が研究用の Worker (`apps/stats`) に渡す。
 * 3 か所が同じ検証を使う。**値はどれもあらかじめ決めた中から選ぶ**ので、作品やアカウントの ID・
 * コード・URL・自由な文が紛れ込む欄は無い (ADR 0815 決定 3)。
 *
 * 種類や値を足す・意味を変えるときは `RESEARCH_LOG_VERSION` を上げ、`docs/stats-records.md` に
 * 1 行足し、ポリシーで告知してから有効にする (ADR 0126 決定 3)。
 */

/** 記録の定義の版。 */
export const RESEARCH_LOG_VERSION = 1;

/** 訪問が続く長さの上限 (ADR 0815 決定 5)。 */
export const VISIT_MAX_MS = 24 * 60 * 60 * 1000;

/** 1 回に受ける件数の上限。 */
export const RESEARCH_LOG_MAX_BATCH = 100;

/** 1 つのページ表示が記録できる件数の上限。 */
export const RESEARCH_LOG_MAX_PER_PAGE = 2_000;

/** 経過時間の刻み。正確な操作の時刻を残さない。 */
export const RESEARCH_LOG_TIME_STEP_MS = 100;

/** 見えているかを分けて測る対象。 */
const TARGETS = ["work", "code", "past"] as const;

/**
 * 操作の種類と、付けてよい値。
 *
 * - `open`: ページを開いた。通常の URL か `?view=` 付きか、自分の作品か、作品の特徴の区間
 * - `shown` / `hidden`: 対象が見えるようになった / 見えなくなった (背面・画面の外を含む)
 * - `code`: 自分でコードを出した / 隠した
 * - `revision`: 過去の版か最新の版を自分で選んだ。いくつ前かは区間で持つ
 * - `remix`: 派生の作成を始めた。作ったかどうかは分からない
 * - `editor`: 自分の作品をエディタで開いた
 */
export const RESEARCH_LOG_EVENTS = {
  open: {
    entry: ["plain", "linked"],
    relation: ["own", "other"],
    live: ["yes", "no"],
    lines: ["0-49", "50-99", "100-199", "200-499", "500-"],
    files: ["1", "2-4", "5-"],
    renderer: ["2d", "webgl", "unknown"],
    assets: ["none", "some"],
    history: ["1", "2-9", "10-49", "50-"],
    origin: ["original", "remix"],
  },
  shown: { target: TARGETS },
  hidden: { target: TARGETS },
  code: { to: ["open", "closed"] },
  revision: { back: ["latest", "1", "2-4", "5-9", "10-49", "50-"] },
  remix: {},
  editor: {},
} as const satisfies Record<
  string,
  Readonly<Record<string, readonly [string, ...string[]]>>
>;

export type ResearchLogKind = keyof typeof RESEARCH_LOG_EVENTS;

/** 欄ごとに、決めた中から 1 つずつ選んだ値。欄はすべて必須。 */
export type Choices<F> = {
  readonly [N in keyof F]: F[N] extends readonly (infer V)[] ? V : never;
};

/** その種類に付ける値。 */
export type ResearchLogValues<K extends ResearchLogKind> = Choices<
  (typeof RESEARCH_LOG_EVENTS)[K]
>;

/** 1 件の操作。 */
export interface ResearchLogEvent {
  /** タブの ID (乱数)。 */
  readonly tab: string;
  /** ページ表示の ID (乱数)。 */
  readonly page: string;
  /** ページ表示の中の通し番号。送り直しを 2 件に数えないための鍵。 */
  readonly seq: number;
  /** 訪問の始まりからの経過時間 (ミリ秒。`RESEARCH_LOG_TIME_STEP_MS` 刻み)。 */
  readonly at: number;
  readonly kind: ResearchLogKind;
  readonly values: Readonly<Record<string, string>>;
}

const ID = /^[0-9a-f]{16}$/;

/** 訪問・タブ・ページ表示の ID の形か。 */
export function isResearchLogId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/** 訪問・タブ・ページ表示の ID を作る。訪問の中だけで使い、次の訪問へ引き継がない。 */
export function newResearchLogId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    ""
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isKind(value: unknown): value is ResearchLogKind {
  return typeof value === "string" && Object.hasOwn(RESEARCH_LOG_EVENTS, value);
}

function isWithin(value: unknown, end: number): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) < end;
}

/** 欄の過不足が無く、どの値も決めた中にあるときだけ返す。 */
export function parseChoices<
  F extends Readonly<Record<string, readonly string[]>>,
>(fields: F, value: unknown): Choices<F> | null {
  if (!isRecord(value)) return null;
  const names = Object.keys(fields);
  if (Object.keys(value).length !== names.length) return null;
  const parsed: Record<string, string> = {};
  for (const name of names) {
    const chosen = value[name];
    if (typeof chosen !== "string" || !fields[name]?.includes(chosen)) {
      return null;
    }
    parsed[name] = chosen;
  }
  return parsed as Choices<F>;
}

function parseEvent(value: unknown): ResearchLogEvent | null {
  if (!isRecord(value) || Object.keys(value).length !== 6) return null;
  const { tab, page, seq, at, kind } = value;
  if (!isResearchLogId(tab) || !isResearchLogId(page) || !isKind(kind)) {
    return null;
  }
  if (!isWithin(seq, RESEARCH_LOG_MAX_PER_PAGE)) return null;
  if (!isWithin(at, VISIT_MAX_MS) || at % RESEARCH_LOG_TIME_STEP_MS !== 0) {
    return null;
  }
  const values = parseChoices<Readonly<Record<string, readonly string[]>>>(
    RESEARCH_LOG_EVENTS[kind],
    value.values
  );
  return values && { tab, page, seq, at, kind, values };
}

/** 操作の列を検証する。1 件でも形が違えば全体を断る (`null`)。 */
export function parseResearchLogEvents(
  value: unknown
): ResearchLogEvent[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0 || value.length > RESEARCH_LOG_MAX_BATCH) return null;
  const events: ResearchLogEvent[] = [];
  for (const item of value) {
    const event = parseEvent(item);
    if (event === null) return null;
    events.push(event);
  }
  return events;
}

/** 本人に渡す 1 件。訪問の ID は、同じ訪問の操作だと分かるように付ける。 */
export interface OwnLogRow {
  readonly visit_id: string;
  readonly day_jst: string;
  readonly tab_id: string | null;
  readonly page_id: string | null;
  readonly seq: number | null;
  readonly log_version: number | null;
  readonly at_ms: number | null;
  readonly kind: string | null;
  readonly detail: string | null;
}

/** 続きの位置。前の頁の最後の行。 */
export interface OwnLogCursor {
  readonly visit: string;
  readonly page: string;
  readonly seq: number;
}

export interface OwnLogPage {
  readonly rows: OwnLogRow[];
  readonly next: OwnLogCursor | null;
}

/**
 * 操作を足した結果。`open` は訪問がまだ使える、`closed` は使えない (送る側は訪問を捨てる)、
 * `limited` は頻度の上限で受けなかった (訪問は使える。後で送り直す)。
 */
export type AppendResult = "open" | "closed" | "limited";

/** 研究用の Worker が本体だけに開く口 (`apps/stats` の `ResearchLog`)。 */
export interface ResearchLogService {
  isRecording(userId: number): Promise<boolean>;
  setRecording(userId: number, recording: boolean): Promise<void>;
  /** 訪問を始めて ID を返す。始められなければ `null`。 */
  startVisit(userId: number): Promise<string | null>;
  append(
    userId: number,
    visitId: string,
    events: unknown
  ): Promise<AppendResult>;
  read(userId: number, cursor: OwnLogCursor | null): Promise<OwnLogPage>;
  erase(userId: number): Promise<void>;
}
