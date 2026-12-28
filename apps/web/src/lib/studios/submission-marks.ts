/**
 * 版のシークバーに付ける、スタジオに提出した版の印 (#915 / ADR 0915)。
 *
 * **返すのは、見る人がその提出を見られるものだけ。** 作品ページはスタジオのことを何も語らないので、
 * 所属していない人には、公開のスタジオに出したものでも返さない。所属者の中の線 (準備中・主催だけの
 * コレクション) は `access.ts` に従う。
 *
 * 版の側の線 (編集の回の途中・引っ込めた回) も版の API と揃える。見られない版は、あることも返さない。
 */

import { viewerSeesLatest } from "../sketches/edit-visibility";
import { isHiddenEntry, readHiddenSessions } from "../sketches/hidden-sessions";
import { replacementSql } from "../sketches/revision-aliases";
import { isSealedAt, type Sketch } from "../sketches/sketch";
import { isEntryShown } from "./access";
import type { StudioRole } from "./studio";

/** 提出の印 1 つ。 */
export interface SubmissionMark {
  readonly revision: string;
  /** 出した先のコレクションの題。 */
  readonly title: string;
}

interface SubmissionRow {
  readonly role: string;
  readonly draft: number;
  readonly hosts_only: number;
  readonly exposed: number;
  readonly added_by: number;
  readonly title: string;
  readonly revision: string;
  /** 台帳の時刻。台帳から片付いた版なら null。 */
  readonly created_at: number | null;
}

/**
 * その人に見せる提出の印 (出した順)。主催のピックは提出ではないので含めない。
 *
 * `sketch` はその人に見せる姿 (`liveSeenBy` を通したもの)。
 */
export async function listSubmissionMarks(
  db: D1Database,
  sketch: Sketch,
  gistId: string,
  viewerId: number
): Promise<SubmissionMark[]> {
  const { results } = await db
    .prepare(
      `SELECT x.role, x.draft, x.hosts_only, x.exposed, x.added_by, x.title,
              x.revision, r.created_at
         FROM (SELECT v.role, c.draft, c.hosts_only, e.exposed, e.added_by, c.title,
                      e.added_at, e.collection_id,
                      ${replacementSql("?2", "e.added_revision")} AS revision
                 FROM studio_entries e
                 JOIN studio_collections c ON c.id = e.collection_id
                 JOIN studios st ON st.id = c.studio_id AND st.deleted_at IS NULL
                 JOIN studio_members v ON v.studio_id = c.studio_id AND v.user_id = ?3
                WHERE e.sketch_id = ?1 AND e.kind = 'entry') AS x
         LEFT JOIN gist_revisions r ON r.gist_id = ?2 AND r.revision = x.revision
        ORDER BY x.added_at, x.collection_id`
    )
    .bind(sketch.id, gistId, viewerId)
    .all<SubmissionRow>();

  const shown = results.filter((row) => {
    // CHECK 制約が値を縛っている (migrations/0028)。
    const role = row.role as StudioRole;
    if (row.draft === 1 && role !== "host") return false;
    return isEntryShown(role, viewerId, row.hosts_only === 1, {
      kind: "entry",
      addedBy: row.added_by,
      exposed: row.exposed === 1,
      sketchVisibility: sketch.visibility,
    });
  });
  const visible =
    shown.length === 0 || viewerId === sketch.ownerId
      ? shown
      : await visibleRevisions(db, sketch, viewerId, shown);
  return visible.map(({ revision, title }) => ({ revision, title }));
}

/** 作者以外が開ける版の行だけにする (版の API の `viewableRevision` と同じ線)。 */
async function visibleRevisions(
  db: D1Database,
  sketch: Sketch,
  viewerId: number,
  rows: readonly SubmissionRow[]
): Promise<SubmissionRow[]> {
  const hidden = await readHiddenSessions(db, sketch);
  const seesLatest =
    rows.some(({ created_at: at }) => at !== null && !isSealedAt(sketch, at)) &&
    (await viewerSeesLatest(db, sketch, viewerId));
  return rows.filter(({ revision, created_at: createdAt }) => {
    // 台帳から片付いた版は区切り済み。引っ込めた回のものかはここでは分からないので、
    // 引っ込めた回のある作品では出さない側に倒す。
    if (createdAt === null) return hidden === null;
    if (isHiddenEntry(hidden, { revision, createdAt })) return false;
    return seesLatest || isSealedAt(sketch, createdAt);
  });
}
