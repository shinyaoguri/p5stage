/**
 * ログイン中の人の操作の記録の読み書き (#1340 / ADR 0815 決定 3〜6)。
 *
 * 利用者の ID は、本体がセッションで確かめたものだけを受ける (`ResearchLog` を呼べるのは
 * service binding を持つ本体だけ)。ここで守る約束:
 *
 * - 止めた・全部消した後に遅れて届いた操作を入れない。**記録する設定・世代・持ち主・期限は、
 *   書く文の中で確かめる** (読んでから書くと、間に止められたときに入ってしまう)
 * - 同じ操作の送り直しを 2 件にしない (`visit_id, page_id, seq` が鍵)
 * - 本人に返す・消すのは、その人の持ち主番号の付いた分だけ
 */

import {
  RESEARCH_LOG_VERSION,
  VISIT_MAX_MS,
  isResearchLogId,
  newResearchLogId,
  parseResearchLogEvents,
} from "@p5stage/shared";

import { dayJst } from "./classify";

/** 操作の記録を残す年数 (ADR 0815 決定 6)。 */
export const LOG_RETENTION_YEARS = 5;

/** 1 つの訪問に残せる操作の数。書き込みを繰り返して容量を使い切らせないための上限。 */
export const MAX_EVENTS_PER_VISIT = 5_000;

/** 本人に 1 回で返す操作の数。 */
export const EXPORT_PAGE_SIZE = 1_000;

function assertUserId(userId: number): void {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error("利用者の ID が正しくない");
  }
}

const CREATE_OWNER = `INSERT INTO log_owners (user_id, owner_id) VALUES (?1, ?2)
ON CONFLICT (user_id) DO NOTHING`;

function createOwner(db: D1Database, userId: number): D1PreparedStatement {
  return db.prepare(CREATE_OWNER).bind(userId, newResearchLogId());
}

/** 記録する設定か。まだ何も持たない人は既定 (記録する)。 */
export async function isRecording(
  db: D1Database,
  userId: number
): Promise<boolean> {
  assertUserId(userId);
  const row = await db
    .prepare(`SELECT recording FROM log_owners WHERE user_id = ?1`)
    .bind(userId)
    .first<{ recording: number }>();
  return row === null || row.recording === 1;
}

/** 止める・再開する。止めるときは世代も進め、続いている訪問をその場で閉じる。 */
export async function setRecording(
  db: D1Database,
  userId: number,
  recording: boolean
): Promise<void> {
  assertUserId(userId);
  await db.batch([
    createOwner(db, userId),
    db
      .prepare(
        `UPDATE log_owners SET recording = ?2, generation = generation + (recording <> ?2)
WHERE user_id = ?1`
      )
      .bind(userId, recording ? 1 : 0),
  ]);
}

/** 訪問を始め、その ID を返す。止めている人なら `null`。 */
export async function startVisit(
  db: D1Database,
  userId: number,
  now: Date
): Promise<string | null> {
  assertUserId(userId);
  const visitId = newResearchLogId();
  const results = await db.batch([
    createOwner(db, userId),
    db
      .prepare(
        `INSERT INTO log_visits (visit_id, owner_id, generation, day_jst, open_until)
SELECT ?2, owner_id, generation, ?3, ?4 FROM log_owners WHERE user_id = ?1 AND recording = 1`
      )
      .bind(userId, visitId, dayJst(now), now.getTime() + VISIT_MAX_MS),
  ]);
  return results[1]?.meta.changes === 1 ? visitId : null;
}

const APPEND = `INSERT INTO log_events (visit_id, page_id, seq, tab_id, log_version, at_ms, kind, detail)
SELECT ?2, value ->> 'page', value ->> 'seq', value ->> 'tab', ?4, value ->> 'at', value ->> 'kind', value -> 'values'
FROM json_each(?3)
WHERE EXISTS (
  SELECT 1 FROM log_visits AS visit JOIN log_owners AS owner USING (owner_id)
  WHERE visit.visit_id = ?2 AND owner.user_id = ?1 AND owner.recording = 1
    AND owner.generation = visit.generation AND visit.open_until > ?5
) AND (SELECT count(*) FROM log_events WHERE visit_id = ?2) + ?6 <= ?7
ON CONFLICT (visit_id, page_id, seq) DO NOTHING`;

/**
 * 操作を足す。形の違うもの・閉じた訪問・ほかの人の訪問・止めた後の分は、何も入れない。
 * 訪問がまだ使えるかを返す。`false` なら、送る側はその訪問を捨てる。
 */
export async function appendEvents(
  db: D1Database,
  userId: number,
  visitId: string,
  body: unknown,
  now: Date
): Promise<boolean> {
  assertUserId(userId);
  const events = parseResearchLogEvents(body);
  if (events === null || !isResearchLogId(visitId)) return false;
  const results = await db.batch<{ open: number }>([
    db
      .prepare(APPEND)
      .bind(
        userId,
        visitId,
        JSON.stringify(events),
        RESEARCH_LOG_VERSION,
        now.getTime(),
        events.length,
        MAX_EVENTS_PER_VISIT
      ),
    db
      .prepare(
        `SELECT count(*) AS open FROM log_visits AS visit JOIN log_owners AS owner USING (owner_id)
WHERE visit.visit_id = ?2 AND owner.user_id = ?1 AND owner.recording = 1
  AND owner.generation = visit.generation AND visit.open_until > ?3`
      )
      .bind(userId, visitId, now.getTime()),
  ]);
  return results[1]?.results[0]?.open === 1;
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

/** 本人の記録を鍵の順に返す。操作の無い訪問も 1 行で返す (操作の欄は `null`)。 */
export async function readOwnLog(
  db: D1Database,
  userId: number,
  cursor: OwnLogCursor | null,
  limit: number = EXPORT_PAGE_SIZE
): Promise<OwnLogPage> {
  assertUserId(userId);
  const after = cursor ?? { visit: "", page: "", seq: -1 };
  const { results: rows } = await db
    .prepare(
      `SELECT visit.visit_id, visit.day_jst, event.tab_id, event.page_id, event.seq,
  event.log_version, event.at_ms, event.kind, event.detail
FROM log_owners AS owner
JOIN log_visits AS visit USING (owner_id)
LEFT JOIN log_events AS event ON event.visit_id = visit.visit_id
WHERE owner.user_id = ?1 AND visit.visit_id >= ?2
  AND (visit.visit_id, coalesce(event.page_id, ''), coalesce(event.seq, 0)) > (?2, ?3, ?4)
ORDER BY visit.visit_id, event.page_id, event.seq
LIMIT ?5`
    )
    .bind(userId, after.visit, after.page, after.seq, limit)
    .all<OwnLogRow>();
  const last = rows.at(-1);
  if (last === undefined || rows.length < limit) return { rows, next: null };
  return {
    rows,
    next: {
      visit: last.visit_id,
      page: last.page_id ?? "",
      seq: last.seq ?? 0,
    },
  };
}

/**
 * 本人の記録を全部消す。世代を先に進めるので、消した後に届いた古い送信は入らない。
 * 記録するかの設定は変えない (ADR 0815 決定 4)。
 */
export async function eraseOwnLog(
  db: D1Database,
  userId: number
): Promise<void> {
  assertUserId(userId);
  const owned = `SELECT owner_id FROM log_owners WHERE user_id = ?1`;
  await db.batch([
    db
      .prepare(
        `UPDATE log_owners SET generation = generation + 1 WHERE user_id = ?1`
      )
      .bind(userId),
    db
      .prepare(
        `DELETE FROM log_events WHERE visit_id IN (SELECT visit_id FROM log_visits WHERE owner_id = (${owned}))`
      )
      .bind(userId),
    db
      .prepare(`DELETE FROM log_visits WHERE owner_id = (${owned})`)
      .bind(userId),
  ]);
}

/** これより前の日に始まった訪問を消す、という境の日 (JST)。 */
export function logRetentionCutoff(now: Date): string {
  const today = dayJst(now);
  return `${String(Number(today.slice(0, 4)) - LOG_RETENTION_YEARS)}${today.slice(4)}`;
}

/** 保持の期限を過ぎた訪問と操作を消し、受け付けを終えた訪問から正確な時刻を消す。 */
export async function purgeExpiredLog(
  db: D1Database,
  now: Date
): Promise<void> {
  const cutoff = logRetentionCutoff(now);
  await db.batch([
    db
      .prepare(
        `DELETE FROM log_events WHERE visit_id IN (SELECT visit_id FROM log_visits WHERE day_jst < ?1)`
      )
      .bind(cutoff),
    db.prepare(`DELETE FROM log_visits WHERE day_jst < ?1`).bind(cutoff),
    db
      .prepare(`UPDATE log_visits SET open_until = NULL WHERE open_until <= ?1`)
      .bind(now.getTime()),
  ]);
}
