/**
 * スタジオに出した行への感想の D1 (#535 / ADR 0120)。
 *
 * 表は `studio_feedback` (migrations/0051)。誰が読めて・書けて・消せるかは `feedback.ts` の
 * 純関数が決め、ここは判断に要る状態を引くことと、読み書きだけを持つ。
 *
 * **出した行が無い・作品が削除済み・スタジオが削除済みなら、文脈を null で返す。** 取り下げた
 * 行の感想は表に残るが (出し直すと戻る — 決定 1)、行が無い間は誰にも返さない。
 *
 * 単体テスト: `test/studios-feedback-store.test.ts` (Node 同梱の SQLite に実際のマイグレーションを
 * 当てて確かめる)。
 */

import { sketchRevisionPath } from "../sketches/content";
import type { Visibility } from "../sketches/sketch";
import { isCodeHidden, memberLabel } from "./access";
import {
  canDeleteFeedback,
  canReportFeedback,
  FEEDBACK_LIST_LIMIT,
  feedbackAccess,
  isFeedbackShown,
  type FeedbackAccess,
  type FeedbackItem,
} from "./feedback";
import { generateStudioId } from "./id";
import type { EntryKind, StudioRole } from "./studio";

/** 出した行の感想を読み書きするときの文脈。 */
export interface FeedbackContext {
  readonly studioId: string;
  readonly collectionId: string;
  readonly sketchId: string;
  readonly role: StudioRole | null;
  readonly viewerId: number;
  readonly access: FeedbackAccess;
  /** 作品の今の版。感想を書くときに記録する (決定 4)。 */
  readonly currentRevision: string;
  readonly ownerLogin: string;
  /** スタジオのページでコードを伏せた行か (版のリンクを出さない)。 */
  readonly codeHidden: boolean;
}

interface ContextRow {
  readonly studio_id: string;
  readonly archived_at: number | null;
  readonly role: string | null;
  readonly draft: number;
  readonly hosts_only: number;
  readonly kind: string;
  readonly added_by: number;
  readonly added_revision: string;
  readonly exposed: number;
  readonly hide_code: number;
  readonly visibility: string;
  readonly current_revision: string | null;
  readonly owner_login: string;
}

/**
 * 出した行の文脈を引く。行・コレクション・作品・スタジオのどれかが無い (削除済みを含む) なら
 * null。所属していなくても行があれば返す (読めるかは `access` が言う)。
 */
export async function getFeedbackContext(
  db: D1Database,
  studioId: string,
  collectionId: string,
  sketchId: string,
  viewerId: number
): Promise<FeedbackContext | null> {
  const row = await db
    .prepare(
      `SELECT st.id AS studio_id, st.archived_at, m.role,
              c.draft, c.hosts_only,
              e.kind, e.added_by, e.added_revision, e.exposed, e.hide_code,
              s.visibility, s.current_revision, u.login AS owner_login
         FROM studio_entries e
         JOIN studio_collections c ON c.id = e.collection_id
         JOIN studios st ON st.id = c.studio_id
         JOIN sketches s ON s.id = e.sketch_id
         JOIN users u ON u.id = s.owner_id
         LEFT JOIN studio_members m ON m.studio_id = st.id AND m.user_id = ?
        WHERE e.collection_id = ? AND e.sketch_id = ? AND st.id = ?
          AND st.deleted_at IS NULL AND s.deleted_at IS NULL`
    )
    .bind(viewerId, collectionId, sketchId, studioId)
    .first<ContextRow>();
  if (row === null) return null;
  return toContext(row, collectionId, sketchId, viewerId);
}

function toContext(
  row: ContextRow,
  collectionId: string,
  sketchId: string,
  viewerId: number
): FeedbackContext {
  const role = row.role as StudioRole | null;
  const visibility = row.visibility as Visibility;
  return {
    studioId: row.studio_id,
    collectionId,
    sketchId,
    role,
    viewerId,
    access: feedbackAccess({
      role,
      viewerId,
      archivedAt: row.archived_at,
      collectionDraft: row.draft === 1,
      hostsOnly: row.hosts_only === 1,
      entry: {
        kind: row.kind as EntryKind,
        addedBy: row.added_by,
        exposed: row.exposed === 1,
        sketchVisibility: visibility,
      },
    }),
    // 出した作品は保存済みだが、Gist を外すと今の版が落ちる。そのときは出した版で記録する。
    currentRevision: row.current_revision ?? row.added_revision,
    ownerLogin: row.owner_login,
    codeHidden: isCodeHidden(row.hide_code === 1, visibility),
  };
}

interface FeedbackRow {
  readonly id: string;
  readonly body: string;
  readonly author_id: number;
  readonly revision: string;
  readonly created_at: number;
  readonly moderation_hold: string | null;
  readonly login: string;
  readonly avatar_url: string | null;
  /** 書いた人がまだ所属していれば、スタジオの中の名前。 */
  readonly display_name: string | null;
}

/**
 * 出した行の感想を古い順に (新しい `FEEDBACK_LIST_LIMIT` 件)。読めない文脈には空を返す
 * (呼ぶ側は先に 404 に倒すが、ここでも漏らさない)。処分中の感想は書いた本人にだけ返す。
 */
export async function listFeedback(
  db: D1Database,
  context: FeedbackContext
): Promise<FeedbackItem[]> {
  if (!context.access.read) return [];
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT f.id, f.body, f.author_id, f.revision, f.created_at, f.moderation_hold,
                u.login, u.avatar_url, m.display_name
           FROM studio_feedback f
           JOIN users u ON u.id = f.author_id
           LEFT JOIN studio_members m ON m.studio_id = f.studio_id AND m.user_id = f.author_id
          WHERE f.collection_id = ? AND f.sketch_id = ? AND f.studio_id = ?
          ORDER BY f.created_at DESC, f.id DESC
          LIMIT ?
       )
       ORDER BY created_at, id`
    )
    .bind(
      context.collectionId,
      context.sketchId,
      context.studioId,
      FEEDBACK_LIST_LIMIT
    )
    .all<FeedbackRow>();

  return results
    .filter((row) =>
      isFeedbackShown(
        row.moderation_hold !== null,
        context.viewerId,
        row.author_id
      )
    )
    .map((row) => toItem(row, context));
}

function toItem(row: FeedbackRow, context: FeedbackContext): FeedbackItem {
  return {
    id: row.id,
    body: row.body,
    authorLogin: row.login,
    authorAvatarUrl: row.avatar_url,
    authorLabel: memberLabel(row.login, row.display_name),
    createdAt: row.created_at,
    revisionPath:
      context.codeHidden || row.revision === context.currentRevision
        ? null
        : sketchRevisionPath(
            context.ownerLogin,
            context.sketchId,
            row.revision
          ),
    own: row.author_id === context.viewerId,
    deletable: canDeleteFeedback(
      context.access,
      context.role,
      context.viewerId,
      row.author_id
    ),
    reportable: canReportFeedback(
      context.access,
      context.viewerId,
      row.author_id
    ),
    held: row.moderation_hold !== null,
  };
}

/**
 * 感想を書く。書けない文脈なら null (呼ぶ側は先に断るが、ここでも書かない)。版は書いた時点の
 * 作品の今の版 (決定 4)。
 */
export async function createFeedback(
  db: D1Database,
  context: FeedbackContext,
  body: string,
  now: number
): Promise<FeedbackItem | null> {
  if (!context.access.write) return null;
  const id = generateStudioId();
  await db
    .prepare(
      `INSERT INTO studio_feedback
              (id, studio_id, collection_id, sketch_id, author_id, body, revision, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      context.studioId,
      context.collectionId,
      context.sketchId,
      context.viewerId,
      body,
      context.currentRevision,
      now
    )
    .run();
  const items = await listFeedback(db, context);
  return items.find((item) => item.id === id) ?? null;
}

/** 感想 1 件を消す・通報するときの対象。 */
export interface FeedbackTarget {
  readonly context: FeedbackContext;
  readonly authorId: number;
  readonly held: boolean;
}

/**
 * 感想 ID から、その感想と出した行の文脈を引く。感想・出した行が無い (取り下げ中を含む)・
 * 削除済みなら null。
 */
export async function getFeedbackTarget(
  db: D1Database,
  studioId: string,
  feedbackId: string,
  viewerId: number
): Promise<FeedbackTarget | null> {
  const row = await db
    .prepare(
      `SELECT f.collection_id, f.sketch_id, f.author_id, f.moderation_hold
         FROM studio_feedback f
        WHERE f.id = ? AND f.studio_id = ?`
    )
    .bind(feedbackId, studioId)
    .first<{
      collection_id: string;
      sketch_id: string;
      author_id: number;
      moderation_hold: string | null;
    }>();
  if (row === null) return null;
  const context = await getFeedbackContext(
    db,
    studioId,
    row.collection_id,
    row.sketch_id,
    viewerId
  );
  if (context === null) return null;
  return {
    context,
    authorId: row.author_id,
    held: row.moderation_hold !== null,
  };
}

/**
 * 感想を消す (決定 5)。行を消し、その感想への未処理の通報を片付ける (1 batch)。消えたら true。
 * 消してよいか (`canDeleteFeedback`) は呼ぶ側が先に確かめる。
 */
export async function deleteFeedback(
  db: D1Database,
  studioId: string,
  feedbackId: string,
  now: number
): Promise<boolean> {
  const [deleted] = await db.batch([
    db
      .prepare(`DELETE FROM studio_feedback WHERE id = ? AND studio_id = ?`)
      .bind(feedbackId, studioId),
    db
      .prepare(
        `UPDATE reports
            SET resolved_at = ?
          WHERE target_type = 'feedback'
            AND target_id = ?
            AND resolved_at IS NULL`
      )
      .bind(now, feedbackId),
  ]);
  return (deleted?.meta.changes ?? 0) > 0;
}

/**
 * スタジオのページに出す、出した行ごとの感想の数 (処分中を除く)。鍵は
 * `feedbackCountKey(collectionId, sketchId)`。所属者にだけ呼ぶ (呼ぶ側 — `loadStudioPage`)。
 */
export async function countFeedbackByEntry(
  db: D1Database,
  studioId: string
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT collection_id, sketch_id, COUNT(*) AS count
         FROM studio_feedback
        WHERE studio_id = ? AND moderation_hold IS NULL
        GROUP BY collection_id, sketch_id`
    )
    .bind(studioId)
    .all<{ collection_id: string; sketch_id: string; count: number }>();
  return new Map(
    results.map((row) => [
      feedbackCountKey(row.collection_id, row.sketch_id),
      row.count,
    ])
  );
}

/** 件数の Map の鍵。 */
export function feedbackCountKey(
  collectionId: string,
  sketchId: string
): string {
  return `${collectionId}/${sketchId}`;
}
