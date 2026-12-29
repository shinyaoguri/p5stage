/**
 * ステージのページの「いま上演中」(#1508 / ADR 1508)。
 *
 * 上演する人が出すと選んだ間だけ、Cast の画面が知らせ続ける。知らせが途切れたら、窓を閉じたか通信が
 * 切れたものとして出さない。上演の記録には使わない (ADR 1451)。
 */

import { openPublicSketch } from "../sketches/listed";
import { NOTICE_LEASE_MS } from "./performance-notice";

/** 1 つのステージに並べる上限。 */
const LIMIT = 20;

export interface StagePerformance {
  readonly performer: string;
  /** ステージの持ち主の上演か。 */
  readonly byOwner: boolean;
  readonly mappingId: string | null;
  /** 映している作品。誰でも開ける作品でなければ null で、あることだけを言う。 */
  readonly work: {
    readonly id: string;
    readonly title: string;
    readonly author: string;
  } | null;
}

/** 上演していると知らせる。続きなら、映している作品と時刻だけを書き換える。 */
export async function notePerformance(
  db: D1Database,
  row: {
    readonly stageId: string;
    readonly performerId: number;
    readonly sketchId: string;
    readonly mappingId: string | null;
  },
  now: number
): Promise<void> {
  const alive = now - NOTICE_LEASE_MS;
  // 途切れた後の知らせは、新しい上演として始める。外したことも引き継がない。
  await db
    .prepare(
      `INSERT INTO stage_performances
         (stage_id, performer_id, sketch_id, mapping_id, started_at, seen_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT (stage_id, performer_id) DO UPDATE SET
         sketch_id = excluded.sketch_id,
         mapping_id = excluded.mapping_id,
         started_at = CASE WHEN seen_at < ?6 THEN ?5 ELSE started_at END,
         hidden = CASE WHEN seen_at < ?6 THEN 0 ELSE hidden END,
         seen_at = excluded.seen_at`
    )
    .bind(row.stageId, row.performerId, row.sketchId, row.mappingId, now, alive)
    .run();
}

export async function endPerformance(
  db: D1Database,
  stageId: string,
  performerId: number
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM stage_performances WHERE stage_id = ? AND performer_id = ?`
    )
    .bind(stageId, performerId)
    .run();
}

/** ステージの持ち主が、上演をページから外す。上演は止まらない。 */
export async function hidePerformance(
  db: D1Database,
  stageId: string,
  performer: string
): Promise<void> {
  await db
    .prepare(
      `UPDATE stage_performances SET hidden = 1
        WHERE stage_id = ?
          AND performer_id = (SELECT id FROM users WHERE login = ?)`
    )
    .bind(stageId, performer)
    .run();
}

/** いま上演中のもの。ステージの持ち主を先頭に、始めた順。 */
export async function listPerformances(
  db: D1Database,
  stageId: string,
  now: number
): Promise<readonly StagePerformance[]> {
  const { results } = await db
    .prepare(
      `SELECT u.login AS performer, p.performer_id = st.owner_id AS by_owner,
              p.mapping_id, s.id, s.title, a.login AS author
         FROM stage_performances p
         JOIN stages st ON st.id = p.stage_id
         JOIN users u ON u.id = p.performer_id
         LEFT JOIN sketches s ON s.id = p.sketch_id AND ${openPublicSketch("s")}
         LEFT JOIN users a ON a.id = s.owner_id
        WHERE p.stage_id = ? AND st.visibility = 'public'
          AND p.hidden = 0 AND p.seen_at >= ?
        ORDER BY by_owner DESC, p.started_at, p.performer_id
        LIMIT ?`
    )
    .bind(stageId, now - NOTICE_LEASE_MS, LIMIT)
    .all<{
      performer: string;
      by_owner: number;
      mapping_id: string | null;
      id: string | null;
      title: string | null;
      author: string | null;
    }>();
  return results.map((row) => ({
    performer: row.performer,
    byOwner: row.by_owner === 1,
    mappingId: row.mapping_id,
    work:
      row.id === null
        ? null
        : { id: row.id, title: row.title ?? "", author: row.author ?? "" },
  }));
}
