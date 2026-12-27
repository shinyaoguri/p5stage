/**
 * 書く過程の早送り (#1511 / ADR 0156 決定 2・7) に出す静止画を選ぶ。
 *
 * 見せるのは区切りの付いた回の静止画だけ。引っ込めた回 (#1499) は、作者以外には**あることも**
 * 伝えない。作品の顔を撮った 1 枚も、引っ込めた回のものなら出さない — 顔は作品そのものを見れば足りる。
 */

import { notHiddenSql } from "./hidden-sessions";
import type { Sketch } from "./sketch";
import { stillsPath, type StillRef } from "./stills";

/** 1 度に流すコマ数の目安。これより多い作品は、回ごとに均等に間引く。 */
export const TIMELAPSE_FRAMES = 72;

/** 並べる回の上限 (新しい方から)。 */
export const TIMELAPSE_SESSIONS = 200;

/** 1 コマ。 */
export interface TimelapseFrame {
  /** 撮った版が台帳に載った時刻。 */
  readonly at: number;
  readonly revision: string;
}

/** 1 回ぶん。 */
export interface TimelapseSession {
  /** 回の終わり (台帳の時刻)。 */
  readonly at: number;
  /** 古い順。作者にだけ、1 枚も無い回も返す。 */
  readonly frames: readonly TimelapseFrame[];
  /** 引っ込めるときに指す番号。作者にだけ返す (番号の飛びから、引っ込めた回があると分かるため)。 */
  readonly seq?: number;
  /** 作者にだけ返す。 */
  readonly hidden?: boolean;
}

/** 静止画の URL。 */
export function stillUrl(sketchId: string, frame: TimelapseFrame): string {
  return `${stillsPath(sketchId)}/${String(frame.at)}-${frame.revision}.jpg`;
}

/** {@link stillUrl} の最後の部分を読む。形が違えば null。 */
export function parseStillName(name: string): StillRef | null {
  const match = /^([0-9]{1,15})-([0-9a-f]{40})\.jpg$/.exec(name);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { revisionAt: Number(match[1]), revision: match[2] };
}

/** `max` 枚まで等間隔に残す。最後の 1 枚 (回の終わりの姿) は必ず残し、2 枚以上なら最初も残す。 */
export function thinFrames<T>(frames: readonly T[], max: number): T[] {
  if (frames.length <= max) return [...frames];
  if (max <= 1) return frames.slice(-1);
  const step = (frames.length - 1) / (max - 1);
  return frames.filter((_, index) => {
    const slot = Math.round(index / step);
    return Math.round(slot * step) === index;
  });
}

/** 作者以外に見せてよい静止画の条件。`?1` が作品、`?2` が見せてよい境。 */
const VISIBLE = `s.sketch_id = ?1 AND s.revision_at <= ?2
        AND ${notHiddenSql("s.sketch_id", "NULL", "s.revision_at")}`;

/** 作者以外が早送りできるか (見せてよい静止画が 2 枚以上あるか)。 */
export async function hasTimelapse(
  db: D1Database,
  sketch: Pick<Sketch, "id" | "sealedThrough">
): Promise<boolean> {
  if (sketch.sealedThrough === null) return false;
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count FROM
         (SELECT 1 FROM sketch_stills s WHERE ${VISIBLE} LIMIT 2)`
    )
    .bind(sketch.id, sketch.sealedThrough)
    .first<{ count: number }>();
  return (row?.count ?? 0) >= 2;
}

/** その静止画を作者以外に見せてよいか。無い静止画は null。 */
export async function stillVisible(
  db: D1Database,
  sketch: Pick<Sketch, "id" | "sealedThrough">,
  still: StillRef
): Promise<boolean | null> {
  const row = await db
    .prepare(
      `SELECT (${VISIBLE}) AS visible FROM sketch_stills s
        WHERE s.sketch_id = ?1 AND s.revision_at = ?3 AND s.revision = ?4`
    )
    .bind(
      sketch.id,
      sketch.sealedThrough ?? -1,
      still.revisionAt,
      still.revision
    )
    .first<{ visible: number }>();
  return row === null ? null : row.visible === 1;
}

/**
 * 早送りの並び (古い順)。`own` (作者本人) なら、引っ込めた回と静止画の無い回も入れる —
 * どちらも、引っ込める・戻すために選べる必要がある。
 */
export async function readTimelapse(
  db: D1Database,
  sketch: Pick<Sketch, "id">,
  own: boolean
): Promise<TimelapseSession[]> {
  const { results } = await db
    .prepare(
      `SELECT e.seq, e.sealed_through, e.hidden_at IS NOT NULL AS hidden,
              s.revision_at, s.revision
         FROM (SELECT * FROM sketch_edit_sessions
                WHERE sketch_id = ?1 AND sealed_through IS NOT NULL
                  AND sealed_through IS NOT sealed_after
                  AND (?2 OR hidden_at IS NULL)
                ORDER BY seq DESC LIMIT ?3) e
         LEFT JOIN sketch_stills s
           ON s.sketch_id = ?1 AND s.revision_at <= e.sealed_through
          AND s.revision_at > COALESCE(e.sealed_after, -1)
        ORDER BY e.seq, s.revision_at, s.revision`
    )
    .bind(sketch.id, own ? 1 : 0, TIMELAPSE_SESSIONS)
    .all<{
      seq: number;
      sealed_through: number;
      hidden: number;
      revision_at: number | null;
      revision: string | null;
    }>();

  const sessions = new Map<
    number,
    { at: number; hidden: boolean; frames: TimelapseFrame[] }
  >();
  for (const row of results) {
    let session = sessions.get(row.seq);
    if (session === undefined) {
      session = {
        at: row.sealed_through,
        hidden: row.hidden === 1,
        frames: [],
      };
      sessions.set(row.seq, session);
    }
    if (row.revision_at !== null && row.revision !== null) {
      session.frames.push({ at: row.revision_at, revision: row.revision });
    }
  }

  const listed = [...sessions].filter(
    ([, session]) => own || session.frames.length > 0
  );
  const max = Math.max(1, Math.floor(TIMELAPSE_FRAMES / (listed.length || 1)));
  return listed.map(([seq, { at, hidden, frames }]) => ({
    at,
    frames: thinFrames(frames, max),
    ...(own ? { seq, hidden } : {}),
  }));
}

/** 並べる版のうち、編集の回の終わりのもの。シークバーが境目の印を付ける (ADR 0156 決定 7)。 */
export async function sessionEnds(
  db: D1Database,
  sketchId: string,
  revisions: readonly string[]
): Promise<ReadonlySet<string>> {
  if (revisions.length === 0) return new Set();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT revision FROM sketch_edit_sessions
        WHERE sketch_id = ?1
          AND revision IN (SELECT value FROM json_each(?2))`
    )
    .bind(sketchId, JSON.stringify(revisions))
    .all<{ revision: string }>();
  return new Set(results.map((row) => row.revision));
}
