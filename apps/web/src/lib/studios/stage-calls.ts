/**
 * ステージのページに出す、作品の募集 (#1111 / ADR 1111)。
 *
 * 出すのは、ステージの持ち主が主催しているスタジオの回だけ。ほかの人がそのステージを指定しても、
 * 持ち主の企画には見せない。見える範囲はスタジオの一覧 (ADR 0116) と同じで、誰が見ても同じ。
 */

/** スタジオとコレクションの作成の画面へ、使うステージを渡す URL の欄。値はステージの ID。 */
export const STAGE_PARAM = "stage";

export interface StageCall {
  readonly studioId: string;
  readonly studioTitle: string;
  readonly hostLogin: string;
  /** 招待なしで参加できるか。 */
  readonly openJoin: boolean;
  readonly collectionId: string;
  readonly title: string;
  readonly opensAt: number | null;
  readonly deadlineAt: number | null;
  /** 受付が始まっているか。 */
  readonly open: boolean;
}

/** 1 つのステージに並べる上限。 */
const LIMIT = 20;

/** 受付中と受付前の募集。受付中を先に、締切の近い順。終わったものは返さない。 */
export async function listStageCalls(
  db: D1Database,
  stageId: string,
  now: number
): Promise<readonly StageCall[]> {
  const { results } = await db
    .prepare(
      `SELECT st.id AS studio_id, st.title AS studio_title, st.join_policy,
              u.login AS host_login, c.id, c.title, c.opens_at, c.deadline_at
         FROM stages s
         JOIN studio_members m ON m.user_id = s.owner_id AND m.role = 'host'
         JOIN studios st ON st.id = m.studio_id
         JOIN studio_collections c ON c.studio_id = st.id AND c.stage_id = s.id
         JOIN users u ON u.id = s.owner_id
        WHERE s.id = ? AND st.visibility = 'public' AND st.deleted_at IS NULL
          AND st.archived_at IS NULL AND st.moderation_hold IS NULL
          AND c.draft = 0 AND (c.deadline_at IS NULL OR c.deadline_at >= ?)
        ORDER BY COALESCE(c.opens_at, 0) > ?, c.deadline_at IS NULL,
                 c.deadline_at, c.created_at DESC, c.id
        LIMIT ?`
    )
    .bind(stageId, now, now, LIMIT)
    .all<{
      studio_id: string;
      studio_title: string;
      join_policy: string;
      host_login: string;
      id: string;
      title: string;
      opens_at: number | null;
      deadline_at: number | null;
    }>();
  return results.map((row) => ({
    studioId: row.studio_id,
    studioTitle: row.studio_title,
    hostLogin: row.host_login,
    openJoin: row.join_policy === "open",
    collectionId: row.id,
    title: row.title,
    opensAt: row.opens_at,
    deadlineAt: row.deadline_at,
    open: row.opens_at === null || row.opens_at <= now,
  }));
}
