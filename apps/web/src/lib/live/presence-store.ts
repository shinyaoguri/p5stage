/**
 * 配信中の印 (`sketches.live_since`) の読み書き (#205 / ADR 0037)。
 *
 * 書くのは Durable Object (`channel.ts`) だけ。判断は `presence.ts` の純ロジックが
 * 持ち、ここは D1 との往復。**書くのは配信の始まりと終わりの 2 回** — 作者がいる間
 * 周期的に呼ばれても、変わり目でなければ読むだけで終わる。
 */

import type { Visibility } from "../sketches/sketch";

import { planLiveSince, type LiveSubject } from "./presence";

/**
 * 配信中として出してよい作品の条件 (`presence.ts` の `canBroadcast` と同じ)。
 *
 * 読んでから書くまでの間に作品が変わりうる (作者が別のタブで限定公開へ変えた) ので、
 * **立てる文そのものに条件を持たせる**。読んだ時点の判断だけを信じて書くと、
 * その隙間で限定公開になった作品に印が立つ。
 */
const BROADCASTABLE_SQL = `visibility = 'public'
          AND current_revision IS NOT NULL
          AND gist_deleted_at IS NULL
          AND deleted_at IS NULL`;

interface LiveSubjectRow {
  readonly visibility: string;
  readonly current_revision: string | null;
  readonly gist_deleted_at: number | null;
  readonly live_since: number | null;
}

/**
 * 作者がいるかどうかに、配信中の印を合わせる。返すのは「この後、配信中か」。
 *
 * **墓石 (削除した作品) も読む** (`getSketch` と違って `deleted_at` で絞らない)。
 * 墓石が立つのは凍結した作品だけなので (`deleteFrozenSketch`)、出せない作品として
 * 扱われる。絞ってしまうと、万一印が残った墓石を倒す道が無くなる。
 *
 * 失敗は投げる。呼び出し側 (Durable Object) が次の起床でやり直す。
 */
export async function syncLiveSince(
  db: D1Database,
  sketchId: string,
  present: boolean,
  now: number
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT visibility, current_revision, gist_deleted_at, live_since
         FROM sketches
        WHERE id = ?`
    )
    .bind(sketchId)
    .first<LiveSubjectRow>();

  const subject: LiveSubject | null =
    row === null
      ? null
      : {
          // CHECK 制約が値を縛っているので、ここでの絞り込みは型を合わせるためだけ。
          visibility: row.visibility as Visibility,
          currentRevision: row.current_revision,
          gistDeletedAt: row.gist_deleted_at,
          liveSince: row.live_since,
        };
  const step = planLiveSince(subject, present);

  if (step.write === "start") {
    // `updated_at` は動かさない。一覧の並びは「最後に手を入れた順」で、エディタを
    // 開いただけで順番が動くと、中身が変わっていない作品が上がってくる。
    const result = await db
      .prepare(
        `UPDATE sketches SET live_since = ?
          WHERE id = ? AND live_since IS NULL
            AND ${BROADCASTABLE_SQL}`
      )
      .bind(now, sketchId)
      .run();
    // 読んでから書くまでの間に出せなくなっていた。立っていないので配信中ではない。
    return result.meta.changes > 0;
  }
  if (step.write === "end") {
    await clearLiveSince(db, sketchId);
  }
  return step.live;
}

/** 配信中の印を倒す。立っていなければ何も書かない。 */
export async function clearLiveSince(
  db: D1Database,
  sketchId: string
): Promise<void> {
  await db
    .prepare(
      `UPDATE sketches SET live_since = NULL
        WHERE id = ? AND live_since IS NOT NULL`
    )
    .bind(sketchId)
    .run();
}

/**
 * 印が立っている作品を、立ってから長いものから引く (Cron の取り残しの掃除)。
 *
 * **公開範囲で絞らない。** 掃除が拾いたいのは、出せなくなったのに立っている行も含む
 * (本来そういう行は無いはずだが、無いことを確かめるのがこの仕事)。部分インデックス
 * `sketches_live` (0021) に乗るので、読むのは立っている行だけ。
 */
export async function listLiveSketchIds(
  db: D1Database,
  limit: number
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT id FROM sketches
        WHERE live_since IS NOT NULL
        ORDER BY live_since
        LIMIT ?`
    )
    .bind(limit)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}
