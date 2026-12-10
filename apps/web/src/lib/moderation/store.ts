/**
 * 通報と運営の処分の D1 (#451 / ADR 0085)。
 *
 * 表は `reports` と `sketches.moderation_hold` (migrations/0038)。判断 (受けるか・
 * 何を書くか) は `report.ts` の純ロジックが持ち、ここは書き込みと読み出しだけ。
 *
 * 単体テスト: `test/moderation-store.test.ts` (Node 同梱の SQLite に実際のマイグレーションを
 * 当てて確かめる)。
 */

import {
  isModerationHold,
  isReportReason,
  type ModerationHold,
  type ReportInput,
  type ReportReason,
} from "./report";

/**
 * 通報を書き、片付いていない通報の通報者が `threshold` 人に達したら作品を仮に外す
 * (決定 1・3)。
 *
 * 同じ人の同じ作品への通報は 1 行 (`UNIQUE`)。2 度目は理由・言葉・時刻を上書きし、
 * 片付いた通報なら未処理に戻す (数え直す)。仮の外しは処分が NULL のときだけ書くので、
 * 運営が外した・戻した作品を上書きしない。
 *
 * 2 つの文は 1 batch (トランザクション) で書く。数え上げが自分の通報を含むようにするため。
 * 通報した人には、外れたかどうかを返さない (呼び出し側も知らなくてよい)。
 */
export async function submitSketchReport(
  db: D1Database,
  sketchId: string,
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
         VALUES ('sketch', ?, ?, ?, ?, ?)
         ON CONFLICT (target_type, target_id, reporter_id) DO UPDATE
            SET reason = excluded.reason,
                note = excluded.note,
                created_at = excluded.created_at,
                resolved_at = NULL`
      )
      .bind(sketchId, reporterId, input.reason, input.note, now),
    db
      .prepare(
        `UPDATE sketches
            SET moderation_hold = 'pending'
          WHERE id = ?
            AND moderation_hold IS NULL
            AND (SELECT COUNT(*)
                   FROM reports
                  WHERE target_type = 'sketch'
                    AND target_id = ?
                    AND resolved_at IS NULL) >= ?`
      )
      .bind(sketchId, sketchId, threshold),
  ]);
}

/**
 * 運営の判断を書く (決定 4)。処分を `hold` にし、その作品の未処理の通報を片付ける。
 *
 * 削除した作品 (tombstone) にも書く — 消えた作品の通報を片付けられるように。作品が
 * 無ければ false。
 */
export async function decideSketchModeration(
  db: D1Database,
  sketchId: string,
  hold: ModerationHold | null,
  now: number
): Promise<boolean> {
  const [updated] = await db.batch([
    db
      .prepare(`UPDATE sketches SET moderation_hold = ? WHERE id = ?`)
      .bind(hold, sketchId),
    db
      .prepare(
        `UPDATE reports
            SET resolved_at = ?
          WHERE target_type = 'sketch'
            AND target_id = ?
            AND resolved_at IS NULL`
      )
      .bind(now, sketchId),
  ]);
  return (updated?.meta.changes ?? 0) > 0;
}

/** 管理画面に出す、未処理の通報 1 件。 */
export interface OpenReport {
  readonly reason: ReportReason;
  readonly note: string | null;
  readonly reporterLogin: string;
  readonly createdAt: number;
}

/** 管理画面に出す、未処理の通報のある作品 1 件。 */
export interface ReportedSketch {
  readonly sketchId: string;
  readonly title: string;
  readonly ownerLogin: string;
  readonly visibility: string;
  readonly deleted: boolean;
  readonly hold: ModerationHold | null;
  /** 新しい順。 */
  readonly reports: readonly OpenReport[];
}

interface OpenReportRow {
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
}

/** 管理画面が一度に読む未処理の通報の上限 (行)。 */
export const OPEN_REPORTS_LIMIT = 500;

/**
 * 未処理の通報のある作品を、通報の多い順 (同じなら最後の通報が新しい順) に並べる。
 * 行を作品ごとに束ねるのは `groupOpenReports`。
 */
export async function listReportedSketches(
  db: D1Database
): Promise<readonly ReportedSketch[]> {
  const { results } = await db
    .prepare(
      `SELECT r.target_id, r.reason, r.note, r.created_at,
              reporter.login AS reporter_login,
              s.title, owner.login AS owner_login, s.visibility, s.deleted_at,
              s.moderation_hold
         FROM reports r
         JOIN sketches s ON s.id = r.target_id
         JOIN users owner ON owner.id = s.owner_id
         JOIN users reporter ON reporter.id = r.reporter_id
        WHERE r.target_type = 'sketch'
          AND r.resolved_at IS NULL
        ORDER BY r.created_at DESC
        LIMIT ?`
    )
    .bind(OPEN_REPORTS_LIMIT)
    .all<OpenReportRow>();
  return groupOpenReports(results);
}

/** 未処理の通報の行 (新しい順) を作品ごとに束ね、通報の多い順に並べる。 */
export function groupOpenReports(
  rows: readonly OpenReportRow[]
): readonly ReportedSketch[] {
  const bySketch = new Map<
    string,
    { sketch: Omit<ReportedSketch, "reports">; reports: OpenReport[] }
  >();
  for (const row of rows) {
    let entry = bySketch.get(row.target_id);
    if (entry === undefined) {
      entry = {
        sketch: {
          sketchId: row.target_id,
          title: row.title,
          ownerLogin: row.owner_login,
          visibility: row.visibility,
          deleted: row.deleted_at !== null,
          hold: isModerationHold(row.moderation_hold)
            ? row.moderation_hold
            : null,
        },
        reports: [],
      };
      bySketch.set(row.target_id, entry);
    }
    // CHECK 制約が値を縛っている。知らない値は「その他」と読む。
    entry.reports.push({
      reason: isReportReason(row.reason) ? row.reason : "other",
      note: row.note,
      reporterLogin: row.reporter_login,
      createdAt: row.created_at,
    });
  }
  // 行は新しい順なので、各作品の先頭が最後の通報。Map は最初に出た順 = 最後の通報が新しい順。
  return [...bySketch.values()]
    .map(({ sketch, reports }) => ({ ...sketch, reports }))
    .sort((a, b) => b.reports.length - a.reports.length);
}

/** 管理画面に出す、運営が外している作品 1 件。 */
export interface HiddenSketch {
  readonly sketchId: string;
  readonly title: string;
  readonly ownerLogin: string;
}

/** 管理画面が一度に出す外している作品の上限。 */
export const HIDDEN_SKETCHES_LIMIT = 100;

/**
 * 運営が一覧から外している作品 (`hidden`)。後から戻せるように管理画面に並べる。
 * 削除した作品は出さない (戻しても誰にも見えない)。
 */
export async function listHiddenSketches(
  db: D1Database
): Promise<readonly HiddenSketch[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.title, u.login
         FROM sketches s
         JOIN users u ON u.id = s.owner_id
        WHERE s.moderation_hold = 'hidden'
          AND s.deleted_at IS NULL
        ORDER BY s.updated_at DESC
        LIMIT ?`
    )
    .bind(HIDDEN_SKETCHES_LIMIT)
    .all<{ id: string; title: string; login: string }>();
  return results.map((row) => ({
    sketchId: row.id,
    title: row.title,
    ownerLogin: row.login,
  }));
}
