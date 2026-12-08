/**
 * 閲覧数の読み書き (D1 — #201 / ADR 0033 の決定 4・6)。
 *
 * 書くのは日次の集計 (`view-fold.ts`) だけ。**閲覧の経路からは呼ばない** (ADR 0025 の
 * 決定 3)。読むのは作者向けの表示だけ。
 */

import type { DailyView } from "./view-fold-plan";

/**
 * 作者から見た閲覧数。作品が無い・tombstone・**作者でない**ときは `null`。
 *
 * 閲覧数は作者にしか見せない (決定 6)。「作者か」の確認と数の取り出しを 1 文に
 * まとめ、確かめずに数だけ読む道を作らない。`view_count` は `Sketch` の型に載せて
 * いないので、作品を返すほかの API から漏れることも無い。
 */
export async function getViewCountForOwner(
  db: D1Database,
  sketchId: string,
  ownerId: number
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT view_count FROM sketches
        WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`
    )
    .bind(sketchId, ownerId)
    .first<{ readonly view_count: number }>();
  return row === null ? null : row.view_count;
}

/**
 * 1 回の batch に載せる作品の数。件数は JSON 1 つにまとめて渡すので、束縛する値の数
 * (1 文 100 個まで) には掛からない。文の長さと 1 回の書き込み量を抑えるための区切り。
 */
const FOLD_CHUNK = 500;

/**
 * その日の行を**置き換え**で書く。同じ日を何度集計しても結果は同じ。
 *
 * 作品が消えていたら (tombstone・行ごと無い) 書かない。beacon を受けた後、集計する
 * までの間に削除されることがある。
 */
const UPSERT_DAY = `INSERT INTO sketch_daily_views (sketch_id, day, views)
  SELECT j.value ->> 'id', ?1, j.value ->> 'views'
    FROM json_each(?2) AS j
   WHERE EXISTS (SELECT 1 FROM sketches s
                  WHERE s.id = j.value ->> 'id' AND s.deleted_at IS NULL)
  ON CONFLICT (sketch_id, day) DO UPDATE SET views = excluded.views`;

/** 合計を行から数え直して書き戻す。差分で足さないので、集計し直してもずれない。 */
const RECOUNT = `UPDATE sketches
    SET view_count = (SELECT COALESCE(SUM(v.views), 0) FROM sketch_daily_views v
                       WHERE v.sketch_id = sketches.id)
  WHERE id IN (SELECT j.value ->> 'id' FROM json_each(?1) AS j)`;

/**
 * 1 日分を集計する。書いた行の数を返す。
 *
 * 行の置き換えと合計の数え直しを 1 batch (トランザクション) で書く。作品が多ければ
 * 何回かに分けるが、途中で切れても**残りは次の起動が同じ日をやり直す** (どちらの文も
 * 何度流しても同じ結果になる)。
 */
export async function foldDailyViews(
  db: D1Database,
  day: string,
  views: readonly DailyView[]
): Promise<number> {
  let written = 0;
  for (let index = 0; index < views.length; index += FOLD_CHUNK) {
    const chunk = JSON.stringify(views.slice(index, index + FOLD_CHUNK));
    const results = await db.batch([
      db.prepare(UPSERT_DAY).bind(day, chunk),
      db.prepare(RECOUNT).bind(chunk),
    ]);
    written += results[0]?.meta.changes ?? 0;
  }
  return written;
}
