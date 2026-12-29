/**
 * 作者が引っ込めた編集の回 (#1499 / ADR 0156 決定 3)。
 *
 * 引っ込めた回の版は、作者以外にはどこからも返さない。版がどの回のものかは、置き場で見分け方が違う。
 *
 * - **台帳にある版** (`gist_revisions`) — 台帳の時刻が回の (`sealed_after`, `sealed_through`] に入るか
 * - **台帳から片付いた版** (作者の Gist から取る — ADR 0109 決定 3) — Gist のコミット時刻は台帳の時刻と
 *   ずれるので使えない。回の終わりの版が Gist の一覧のどこにあるかで分ける ({@link hiddenCommits})
 *
 * **作品の顔の版だけは、引っ込めた回に入っていても見せる。** 引っ込めるのは過程で、作品ではない。
 * 顔が次の回へ進めば、前の顔も引っ込む。
 */

import type { Sketch } from "./sketch";

/** 回 1 つの範囲。 */
export interface SessionSpan {
  /** 前の回の境 (台帳の時刻)。null なら最初から。 */
  readonly after: number | null;
  /** この回の境 (台帳の時刻)。null なら回は空。 */
  readonly through: number | null;
  /** 回の終わりの版。 */
  readonly revision: string;
  readonly hidden: boolean;
}

/** 引っ込めた回のある作品の、すべての回 (古い順)。 */
export interface HiddenSessions {
  readonly sketchId: string;
  /** 作品の顔の版。引っ込めた回に入っていても見せる。 */
  readonly face: string | null;
  readonly spans: readonly SessionSpan[];
}

/**
 * 引っ込めた回を引く。1 つも無ければ null (ほとんどの作品はこちらで、行を読まない)。
 *
 * すべての回を返すのは、Gist の一覧で引っ込めた回の範囲を決めるのに、隣の回の終わりの版が要るため。
 */
export async function readHiddenSessions(
  db: D1Database,
  sketch: Pick<Sketch, "id" | "publishedRevision">
): Promise<HiddenSessions | null> {
  const { results } = await db
    .prepare(
      `SELECT sealed_after, sealed_through, revision,
              hidden_at IS NOT NULL AS hidden
         FROM sketch_edit_sessions
        WHERE sketch_id = ?1
          AND EXISTS (SELECT 1 FROM sketch_edit_sessions h
                       WHERE h.sketch_id = ?1 AND h.hidden_at IS NOT NULL)
        ORDER BY seq`
    )
    .bind(sketch.id)
    .all<{
      sealed_after: number | null;
      sealed_through: number | null;
      revision: string;
      hidden: number;
    }>();
  if (results.length === 0) return null;
  return {
    sketchId: sketch.id,
    face: sketch.publishedRevision,
    spans: results.map((row) => ({
      after: row.sealed_after,
      through: row.sealed_through,
      revision: row.revision,
      hidden: row.hidden === 1,
    })),
  };
}

/** 台帳の版が、引っ込めた回のものか。`createdAt` は台帳の時刻。 */
export function isHiddenEntry(
  hidden: HiddenSessions | null,
  entry: { readonly revision: string; readonly createdAt: number }
): boolean {
  if (hidden === null || entry.revision === hidden.face) return false;
  return hidden.spans.some(
    (span) =>
      span.hidden &&
      span.through !== null &&
      entry.createdAt <= span.through &&
      (span.after === null || entry.createdAt > span.after)
  );
}

/**
 * {@link isHiddenEntry} と同じ判断を SQL に書いたもの。**見せてよい**行に当たる条件。
 * `sketchId`・`revision`・`createdAt` は SQL の式。
 */
export function notHiddenSql(
  sketchId: string,
  revision: string,
  createdAt: string
): string {
  return `NOT EXISTS (
            SELECT 1 FROM sketch_edit_sessions h
             WHERE h.sketch_id = ${sketchId} AND h.hidden_at IS NOT NULL
               AND ${createdAt} <= h.sealed_through
               AND (h.sealed_after IS NULL OR ${createdAt} > h.sealed_after)
               AND ${revision} IS NOT (SELECT f.published_revision FROM sketches f
                                        WHERE f.id = h.sketch_id))`;
}

/**
 * Gist の一覧 (新しい順・重複なし) の各コミットが、引っ込めた回のものか。まだ決められないものは
 * null (続きのページを読めば決まる)。
 *
 * 回の終わりの版を一覧の中の目印にする。目印と次の目印の間のコミットは、新しい側の目印の回のもの。
 * 目印が一覧に見つからない回があると、その前後の回と境が付かない。そのときは**入りうる回のどれかが
 * 引っ込めてあれば伏せる** (見せる側へ倒さない)。
 *
 * @param complete 一覧を最後まで読み終えたか
 */
export function hiddenCommits(
  revisions: readonly string[],
  complete: boolean,
  hidden: HiddenSessions | null
): (boolean | null)[] {
  if (hidden === null) return revisions.map(() => false);
  const { spans, face } = hidden;
  const indexOf = new Map(spans.map((span, index) => [span.revision, index]));
  const anyHidden = (from: number, to: number): boolean =>
    spans.slice(from, to + 1).some((span) => span.hidden);

  const result: (boolean | null)[] = [];
  // 今いる範囲に入りうる、いちばん新しい回。最初の目印より新しい側では、最後の回から。
  let newest = spans.length - 1;
  let start = 0;
  const close = (end: number, oldest: number): void => {
    const verdict = anyHidden(oldest, newest);
    for (let i = start; i < end; i += 1) result[i] = verdict;
    start = end;
  };
  revisions.forEach((revision, index) => {
    const span = indexOf.get(revision);
    // 並びが逆の目印 (前の版へ戻した回など) では範囲を狭めない。
    if (span === undefined || span > newest) return;
    close(index, span + 1);
    newest = span;
  });
  if (complete) close(revisions.length, 0);
  else {
    // 次の目印がまだ見えていない。どの回に入っても答えが同じなら、待たずに決める。
    const verdict = anyHidden(0, newest) ? null : false;
    for (let i = start; i < revisions.length; i += 1) result[i] = verdict;
  }
  return result.map((verdict, index) =>
    revisions[index] === face ? false : verdict
  );
}

/**
 * 回を引っ込める・戻す。その回が無ければ false。
 *
 * 引っ込めるときは、その回の版から撮って差し替えで外れたサムネイルの回収を早める。外れた 1 枚は
 * 30 日残る (ADR 0036・0134) が、引っ込めた回の絵を残す理由は無い。今も使っている 1 枚は、回収の
 * 側が消す直前に照合して残す。
 */
export async function setSessionHidden(
  db: D1Database,
  sketch: Pick<Sketch, "id" | "gistId">,
  seq: number,
  hide: boolean,
  now: number
): Promise<boolean> {
  const update = db
    .prepare(
      // もう引っ込めてある回をもう一度引っ込めても、時刻は動かさない。
      `UPDATE sketch_edit_sessions
          SET hidden_at = ${hide ? "COALESCE(hidden_at, ?3)" : "NULL"}
        WHERE sketch_id = ?1 AND seq = ?2`
    )
    .bind(...(hide ? [sketch.id, seq, now] : [sketch.id, seq]));
  if (!hide || sketch.gistId === null) {
    return (await update.run()).meta.changes > 0;
  }
  const [updated] = await db.batch([
    update,
    db
      .prepare(
        `UPDATE thumbnail_retirements SET due_at = MIN(due_at, ?4)
          WHERE sketch_id = ?1
            AND EXISTS (
              SELECT 1 FROM sketch_edit_sessions e
                JOIN gist_revisions r ON r.gist_id = ?3
                 AND r.created_at <= e.sealed_through
                 AND (e.sealed_after IS NULL OR r.created_at > e.sealed_after)
               WHERE e.sketch_id = ?1 AND e.seq = ?2
                 AND instr(thumbnail_retirements.key, r.revision) > 0)`
      )
      .bind(sketch.id, seq, sketch.gistId, now),
  ]);
  return (updated?.meta.changes ?? 0) > 0;
}
