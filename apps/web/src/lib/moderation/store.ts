/**
 * 通報と運営の処分の D1 (#451 / #529 / ADR 0085)。
 *
 * 表は `reports` と `sketches.moderation_hold` (migrations/0038)・`studios.moderation_hold`
 * (0049)。判断 (受けるか・何を書くか) は `report.ts` の純ロジックが持ち、ここは書き込みと読み出しだけ。
 *
 * 単体テスト: `test/moderation-store.test.ts` (Node 同梱の SQLite に実際のマイグレーションを
 * 当てて確かめる)。
 */

import {
  isModerationHold,
  isReportReason,
  isReportTarget,
  type ModerationHold,
  type ReportInput,
  type ReportReason,
  type ReportTarget,
} from "./report";

/** 処分の列を持つ表。種類から引く (SQL に値を埋めず、決まったものから選ぶ)。 */
const TARGET_TABLES: Record<
  ReportTarget,
  "sketches" | "studios" | "studio_feedback" | "user_collections"
> = {
  sketch: "sketches",
  studio: "studios",
  feedback: "studio_feedback",
  collection: "user_collections",
};

/**
 * 通報を書き、片付いていない通報の通報者が `threshold` 人に達したら対象を仮に外す
 * (決定 1・3)。
 *
 * 同じ人の同じ対象への通報は 1 行 (`UNIQUE`)。2 度目は理由・言葉・時刻を上書きし、
 * 片付いた通報なら未処理に戻す (数え直す)。仮の外しは処分が NULL のときだけ書くので、
 * 運営が外した・戻した対象を上書きしない。数えるのは同じ種類の通報だけ (作品とスタジオの
 * ID が同じ文字列でも混ざらない)。
 *
 * 2 つの文は 1 batch (トランザクション) で書く。数え上げが自分の通報を含むようにするため。
 * 通報した人には、外れたかどうかを返さない (呼び出し側も知らなくてよい)。
 */
async function submitReport(
  db: D1Database,
  target: ReportTarget,
  targetId: string,
  reporterId: number,
  input: ReportInput,
  threshold: number,
  now: number
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO reports
                (target_type, target_id, reporter_id, reason, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (target_type, target_id, reporter_id) DO UPDATE
            SET reason = excluded.reason,
                note = excluded.note,
                created_at = excluded.created_at,
                resolved_at = NULL`
      )
      .bind(target, targetId, reporterId, input.reason, input.note, now),
    db
      .prepare(
        `UPDATE ${TARGET_TABLES[target]}
            SET moderation_hold = 'pending'
          WHERE id = ?
            AND moderation_hold IS NULL
            AND (SELECT COUNT(*)
                   FROM reports
                  WHERE target_type = ?
                    AND target_id = ?
                    AND resolved_at IS NULL) >= ?`
      )
      .bind(targetId, target, targetId, threshold),
  ]);
}

/** 作品の通報を書く (#451)。中身は `submitReport`。 */
export async function submitSketchReport(
  db: D1Database,
  sketchId: string,
  reporterId: number,
  input: ReportInput,
  threshold: number,
  now: number
): Promise<void> {
  await submitReport(db, "sketch", sketchId, reporterId, input, threshold, now);
}

/**
 * スタジオの通報を書く (#529)。中身は `submitReport`。仮の外し (`pending`) が効くのは
 * 一覧から外すことだけで、説明文と参加は運営が制限 (`hidden`) したときにだけ止まる。
 */
export async function submitStudioReport(
  db: D1Database,
  studioId: string,
  reporterId: number,
  input: ReportInput,
  threshold: number,
  now: number
): Promise<void> {
  await submitReport(db, "studio", studioId, reporterId, input, threshold, now);
}

/**
 * 感想の通報を書く (#535 / ADR 0120 決定 6)。中身は `submitReport`。感想の仮の処分
 * (`pending`) は、書いた本人以外に本文を見せない (スタジオの仮の処分と違って隠す)。
 */
export async function submitFeedbackReport(
  db: D1Database,
  feedbackId: string,
  reporterId: number,
  input: ReportInput,
  threshold: number,
  now: number
): Promise<void> {
  await submitReport(
    db,
    "feedback",
    feedbackId,
    reporterId,
    input,
    threshold,
    now
  );
}

/** 個人のコレクションの通報を書く (#1540)。仮の処分が効くのは、プロフィールの一覧から外すことだけ。 */
export async function submitCollectionReport(
  db: D1Database,
  collectionId: string,
  reporterId: number,
  input: ReportInput,
  threshold: number,
  now: number
): Promise<void> {
  await submitReport(
    db,
    "collection",
    collectionId,
    reporterId,
    input,
    threshold,
    now
  );
}

/**
 * 運営の判断を書く (決定 4)。処分を `hold` にし、その対象の未処理の通報を片付ける。
 *
 * 削除した対象 (tombstone) にも書く — 消えた対象の通報を片付けられるように。対象が
 * 無ければ false。
 */
export async function decideModeration(
  db: D1Database,
  target: ReportTarget,
  targetId: string,
  hold: ModerationHold | null,
  now: number
): Promise<boolean> {
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE ${TARGET_TABLES[target]} SET moderation_hold = ? WHERE id = ?`
      )
      .bind(hold, targetId),
    db
      .prepare(
        `UPDATE reports
            SET resolved_at = ?
          WHERE target_type = ?
            AND target_id = ?
            AND resolved_at IS NULL`
      )
      .bind(now, target, targetId),
  ]);
  return (updated?.meta.changes ?? 0) > 0;
}

/** 作品の処分を書く (#451)。 */
export function decideSketchModeration(
  db: D1Database,
  sketchId: string,
  hold: ModerationHold | null,
  now: number
): Promise<boolean> {
  return decideModeration(db, "sketch", sketchId, hold, now);
}

/** 感想の処分を書く (#535)。 */
export function decideFeedbackModeration(
  db: D1Database,
  feedbackId: string,
  hold: ModerationHold | null,
  now: number
): Promise<boolean> {
  return decideModeration(db, "feedback", feedbackId, hold, now);
}

/** スタジオの処分を書く (#529)。 */
export function decideStudioModeration(
  db: D1Database,
  studioId: string,
  hold: ModerationHold | null,
  now: number
): Promise<boolean> {
  return decideModeration(db, "studio", studioId, hold, now);
}

/** 管理画面に出す、未処理の通報 1 件。 */
export interface OpenReport {
  readonly reason: ReportReason;
  readonly note: string | null;
  readonly reporterLogin: string;
  readonly createdAt: number;
}

/** 管理画面に出す、未処理の通報のある作品・スタジオ・感想 1 件。 */
export interface ReportedTarget {
  readonly targetType: ReportTarget;
  readonly targetId: string;
  /** 作品とスタジオは題。感想は付いたスタジオの題。 */
  readonly title: string;
  /** 作品の作者・スタジオの作成者・感想を書いた人。 */
  readonly ownerLogin: string;
  /** 作品は `public` / `unlisted`、スタジオと感想はスタジオの `members` / `unlisted` / `public`。 */
  readonly visibility: string;
  /**
   * 感想の本文か、コレクションの説明 (ほかは null)。運営はページで読めないことがあるので、
   * 判断に要る全文を管理画面に出す (ADR 0120 決定 6)。
   */
  readonly body: string | null;
  /** 感想が付いたスタジオ (感想のときだけ。ほかは null)。 */
  readonly studioId: string | null;
  readonly deleted: boolean;
  readonly hold: ModerationHold | null;
  /** 新しい順。 */
  readonly reports: readonly OpenReport[];
}

interface OpenReportRow {
  readonly target_type: string;
  readonly target_id: string;
  readonly reason: string;
  readonly note: string | null;
  readonly created_at: number;
  readonly reporter_login: string;
  readonly title: string;
  readonly owner_login: string;
  readonly visibility: string;
  readonly deleted_at: number | null;
  readonly moderation_hold: string | null;
  readonly body: string | null;
  readonly studio_id: string | null;
}

/** 管理画面が一度に読む未処理の通報の上限 (行)。作品とスタジオを合わせて数える。 */
export const OPEN_REPORTS_LIMIT = 500;

/**
 * 未処理の通報のある作品・スタジオ・感想を、通報の多い順 (同じなら最後の通報が新しい順) に
 * 混ぜて並べる (#529 — 種類の列を足して混ぜる)。行を対象ごとに束ねるのは `groupOpenReports`。
 */
export async function listReportedTargets(
  db: D1Database
): Promise<readonly ReportedTarget[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT r.target_type, r.target_id, r.reason, r.note, r.created_at,
                reporter.login AS reporter_login,
                s.title, owner.login AS owner_login, s.visibility, s.deleted_at,
                s.moderation_hold, NULL AS body, NULL AS studio_id
           FROM reports r
           JOIN sketches s ON s.id = r.target_id
           JOIN users owner ON owner.id = s.owner_id
           JOIN users reporter ON reporter.id = r.reporter_id
          WHERE r.target_type = 'sketch'
            AND r.resolved_at IS NULL
         UNION ALL
         SELECT r.target_type, r.target_id, r.reason, r.note, r.created_at,
                reporter.login AS reporter_login,
                st.title, owner.login AS owner_login, st.visibility,
                st.deleted_at, st.moderation_hold, NULL AS body, NULL AS studio_id
           FROM reports r
           JOIN studios st ON st.id = r.target_id
           JOIN users owner ON owner.id = st.owner_id
           JOIN users reporter ON reporter.id = r.reporter_id
          WHERE r.target_type = 'studio'
            AND r.resolved_at IS NULL
         UNION ALL
         SELECT r.target_type, r.target_id, r.reason, r.note, r.created_at,
                reporter.login AS reporter_login,
                st.title, author.login AS owner_login, st.visibility,
                st.deleted_at, f.moderation_hold, f.body, f.studio_id
           FROM reports r
           JOIN studio_feedback f ON f.id = r.target_id
           JOIN studios st ON st.id = f.studio_id
           JOIN users author ON author.id = f.author_id
           JOIN users reporter ON reporter.id = r.reporter_id
          WHERE r.target_type = 'feedback'
            AND r.resolved_at IS NULL
         UNION ALL
         SELECT r.target_type, r.target_id, r.reason, r.note, r.created_at,
                reporter.login AS reporter_login,
                c.title, owner.login AS owner_login, c.visibility,
                NULL AS deleted_at, c.moderation_hold,
                NULLIF(c.description, '') AS body, NULL AS studio_id
           FROM reports r
           JOIN user_collections c ON c.id = r.target_id
           JOIN users owner ON owner.id = c.owner_id
           JOIN users reporter ON reporter.id = r.reporter_id
          WHERE r.target_type = 'collection'
            AND r.resolved_at IS NULL
       )
        ORDER BY created_at DESC
        LIMIT ?`
    )
    .bind(OPEN_REPORTS_LIMIT)
    .all<OpenReportRow>();
  return groupOpenReports(results);
}

/** 未処理の通報の行 (新しい順) を対象ごとに束ね、通報の多い順に並べる。 */
export function groupOpenReports(
  rows: readonly OpenReportRow[]
): readonly ReportedTarget[] {
  const byTarget = new Map<
    string,
    { target: Omit<ReportedTarget, "reports">; reports: OpenReport[] }
  >();
  for (const row of rows) {
    // CHECK 制約が値を縛っている。知らない値は作品と読む。
    const targetType = isReportTarget(row.target_type)
      ? row.target_type
      : "sketch";
    // 作品とスタジオの ID が同じ文字列でも束ねない。
    const key = `${targetType}:${row.target_id}`;
    let entry = byTarget.get(key);
    if (entry === undefined) {
      entry = {
        target: {
          targetType,
          targetId: row.target_id,
          title: row.title,
          ownerLogin: row.owner_login,
          visibility: row.visibility,
          deleted: row.deleted_at !== null,
          hold: isModerationHold(row.moderation_hold)
            ? row.moderation_hold
            : null,
          body: row.body,
          studioId: row.studio_id,
        },
        reports: [],
      };
      byTarget.set(key, entry);
    }
    entry.reports.push({
      reason: isReportReason(row.reason) ? row.reason : "other",
      note: row.note,
      reporterLogin: row.reporter_login,
      createdAt: row.created_at,
    });
  }
  // 行は新しい順なので、各対象の先頭が最後の通報。Map は最初に出た順 = 最後の通報が新しい順。
  return [...byTarget.values()]
    .map(({ target, reports }) => ({ ...target, reports }))
    .sort((a, b) => b.reports.length - a.reports.length);
}

/** 管理画面に出す、運営が処分している作品・スタジオ・感想 1 件。 */
export interface HiddenTarget {
  readonly targetType: ReportTarget;
  readonly targetId: string;
  /** 作品とスタジオは題。感想は付いたスタジオの題。 */
  readonly title: string;
  readonly ownerLogin: string;
  /** 感想の本文か、コレクションの説明 (ほかは null)。 */
  readonly body: string | null;
}

/** 管理画面が一度に出す処分中の対象の上限 (種類ごと)。 */
export const HIDDEN_TARGETS_LIMIT = 100;

/**
 * 運営が一覧から外している作品、制限しているスタジオ、非表示にしている感想 (どれも `hidden`)。
 * 後から戻せるように管理画面に並べる。作品・スタジオ・感想の順、それぞれ新しい順。削除した
 * ものは出さない (戻しても誰にも見えない)。消した感想は行ごと無い。
 */
export async function listHiddenTargets(
  db: D1Database
): Promise<readonly HiddenTarget[]> {
  type Row = {
    id: string;
    title: string;
    login: string;
    body?: string | null;
  };
  const [sketches, studios, feedback, collections] = await Promise.all([
    db
      .prepare(
        `SELECT s.id, s.title, u.login
           FROM sketches s
           JOIN users u ON u.id = s.owner_id
          WHERE s.moderation_hold = 'hidden'
            AND s.deleted_at IS NULL
          ORDER BY s.updated_at DESC
          LIMIT ?`
      )
      .bind(HIDDEN_TARGETS_LIMIT)
      .all<Row>(),
    db
      .prepare(
        `SELECT st.id, st.title, u.login
           FROM studios st
           JOIN users u ON u.id = st.owner_id
          WHERE st.moderation_hold = 'hidden'
            AND st.deleted_at IS NULL
          ORDER BY st.updated_at DESC
          LIMIT ?`
      )
      .bind(HIDDEN_TARGETS_LIMIT)
      .all<Row>(),
    db
      .prepare(
        `SELECT f.id, st.title, u.login, f.body
           FROM studio_feedback f
           JOIN studios st ON st.id = f.studio_id
           JOIN users u ON u.id = f.author_id
          WHERE f.moderation_hold = 'hidden'
            AND st.deleted_at IS NULL
          ORDER BY f.created_at DESC
          LIMIT ?`
      )
      .bind(HIDDEN_TARGETS_LIMIT)
      .all<Row>(),
    db
      .prepare(
        `SELECT c.id, c.title, u.login, NULLIF(c.description, '') AS body
           FROM user_collections c
           JOIN users u ON u.id = c.owner_id
          WHERE c.moderation_hold = 'hidden'
          ORDER BY c.updated_at DESC
          LIMIT ?`
      )
      .bind(HIDDEN_TARGETS_LIMIT)
      .all<Row>(),
  ]);
  const rows = (target: ReportTarget, found: readonly Row[]): HiddenTarget[] =>
    found.map((row) => ({
      targetType: target,
      targetId: row.id,
      title: row.title,
      ownerLogin: row.login,
      body: row.body ?? null,
    }));
  return [
    ...rows("sketch", sketches.results),
    ...rows("studio", studios.results),
    ...rows("feedback", feedback.results),
    ...rows("collection", collections.results),
  ];
}
