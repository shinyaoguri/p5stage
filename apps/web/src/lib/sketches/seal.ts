/**
 * 編集の回の区切り (#679 / ADR 0108 決定 1)。
 *
 * 作者がエディタで保存した版は、区切りが付くまで作者以外に見せない。区切りが付くと、
 * その時点の作者の最新 (`current_revision`) が作品の顔 (`published_revision`) になり、
 * それまでに台帳へ載った版がすべて作者以外にも見えるようになる (`sealed_through`)。
 *
 * 区切りは次のどちらか早い方 (打つのは Durable Object と日次の Cron。ここは D1 の読み書きだけ)。
 *
 * - 作者の接続が切れた (エディタを閉じた・失効した。最後の 1 本) — `channel.ts`
 * - 30 分保存が無い (`EDIT_SEAL_IDLE_MS`) — 作者がいる間の alarm と、取りこぼしの網の Cron
 *
 * **どれも冪等。** 区切っていない版が無ければ何も書かない。同じ作品を 2 か所 (DO と Cron) から
 * 同時に区切っても、後の方は空振りする。
 *
 * 区切るたびに編集の回の表 (`sketch_edit_sessions` — #447 / ADR 0156 決定 4) に 1 行増える。
 * 書くのは顔の列のトリガー (migration 0065) で、ここからは書かない (`seal-sql.ts`)。
 *
 * **区切りは Gist への同期を待たない** (#1173 / ADR 0153 の追記)。Gist へ後から送る作品
 * (`gist-outbox.ts`) で、作者の最新がまだ控えにあっても、その版をすぐ作品の顔にする。中身は R2 の
 * コピーから出せる。顔にした版には急ぎの印を付け、作者を返す (`unsyncedBy`)。呼び出し側はその作者の
 * 送り手を起こす。届いたときに顔を動かす処理は無いので、遅れた同期の結果で顔は戻らない。
 *
 * 以前は「届いたら区切る」予約 (`gist_sync_state.seal_revision` — #1017) にしていた。もう書かず、
 * 残っている予約は区切ったときに消す — 前の版のコードの送り手 (本番の更新の途中) が、古い予約で
 * 顔を戻さないため。列は 2 段目で外す (ADR 0158)。
 */

import { SEAL_ASSIGNMENTS } from "./seal-sql";

/**
 * 区切りを付ける条件 (編集中の版がある)。部分索引 `sketches_unsealed` と同じ式。
 *
 * 削除した作品 (tombstone) は `current_revision` を外すので当たらない。凍結した作品は
 * 区切る — Gist が消えても、それまでに保存した版は作者のもので、伏せたまま残す理由が無い。
 */
function unsealedSql(alias: string): string {
  return `${alias}.current_revision IS NOT NULL
          AND ${alias}.published_revision IS NOT ${alias}.current_revision`;
}

/**
 * 区切る文の RETURNING に添える、顔にした版がまだ Gist に届いていない (控えにある) ときの作者。
 * 届いている・同期していないなら NULL。
 */
const UNSYNCED_BY = `(SELECT t.user_id FROM gist_sync_state t
                       JOIN gist_outbox o ON o.gist_id = t.gist_id
                      WHERE t.gist_id = sketches.gist_id
                        AND o.revision = sketches.published_revision) AS unsynced_by`;

/**
 * 30 分保存が無い (区切っていない版のうち、いちばん新しい版が `cutoff` より前に台帳へ
 * 載った) という条件。`cutoff` は SQL の式 (`?3` など) で渡す。
 */
function idleSql(alias: string, cutoff: string): string {
  return `NOT EXISTS (SELECT 1 FROM gist_revisions r
                       WHERE r.gist_id = ${alias}.gist_id AND r.created_at > ${cutoff})`;
}

/**
 * 文に、使っている番号の引数 (`?N` の最大まで) だけを渡す。D1 は渡した数と文の引数の数が
 * 合わないと断るので、同じ値の並びを使う文ごとに切りそろえる。
 */
function bindUsed(
  statement: D1PreparedStatement,
  sql: string,
  values: readonly unknown[]
): D1PreparedStatement {
  const used = Math.max(
    0,
    ...Array.from(sql.matchAll(/\?(\d+)/g), (match) => Number(match[1]))
  );
  return statement.bind(...values.slice(0, used));
}

/** 区切りの結果。 */
export interface SealedEdit {
  /** 新しい顔の版。 */
  readonly revision: string;
  /**
   * 顔にした版がまだ Gist に届いていなければ、その作者。送り手を急ぎで起こす
   * (`wakeGistSync`)。届いている・同期していないなら null。
   */
  readonly unsyncedBy: number | null;
}

/** まとめて区切った作品 1 件。 */
export interface SealedSketch extends SealedEdit {
  readonly id: string;
}

interface SealedRow {
  readonly id: string;
  readonly published_revision: string | null;
  readonly unsynced_by: number | null;
}

function toSealed(row: SealedRow): SealedSketch[] {
  return row.published_revision === null
    ? []
    : [
        {
          id: row.id,
          revision: row.published_revision,
          unsyncedBy: row.unsynced_by,
        },
      ];
}

/**
 * 作品 1 件の区切り。`condition` は `s` (作品) についての追加の条件。`values` は `?1` が作品の ID、
 * `?2` が時刻、`?3` 以降は `condition` が使う。区切る文・急ぎの印の文・予約を消す文を 1 つの
 * batch (トランザクション) で流す。区切る版が無ければ null。
 */
async function sealOne(
  db: D1Database,
  condition: string,
  values: readonly unknown[],
  touch: boolean
): Promise<SealedEdit | null> {
  const statement = (sql: string) => bindUsed(db.prepare(sql), sql, values);
  const [sealed] = await db.batch<SealedRow>([
    statement(
      `UPDATE sketches
          SET ${SEAL_ASSIGNMENTS}${touch ? ", updated_at = ?2" : ""}
        WHERE id = ?1
          AND EXISTS (SELECT 1 FROM sketches s
                       WHERE s.id = sketches.id AND ${unsealedSql("s")}${condition})
        RETURNING id, published_revision, ${UNSYNCED_BY}`
    ),
    statement(
      `UPDATE gist_outbox SET urgent = 1
        WHERE urgent = 0
          AND (gist_id, revision) = (
            SELECT s.gist_id, s.published_revision FROM sketches s WHERE s.id = ?1)`
    ),
    statement(
      `UPDATE gist_sync_state SET seal_revision = NULL
        WHERE seal_revision IS NOT NULL
          AND gist_id = (SELECT s.gist_id FROM sketches s
                          WHERE s.id = ?1
                            AND s.published_revision IS s.current_revision)`
    ),
  ]);
  const [result] = (sealed?.results ?? []).flatMap(toSealed);
  return result === undefined
    ? null
    : { revision: result.revision, unsyncedBy: result.unsyncedBy };
}

/**
 * 作品の編集の回に区切りを付ける。
 *
 * `touch` なら一覧の並び (`updated_at`) も進める。エディタの保存は並びを動かさないので
 * (`files.ts`)、編集の回が終わって顔が変わった時点で「最後に手を入れた」ことにする。
 * 取り込み・再検証などエディタの外で版が進んだ経路は、今までどおり並びを動かさない。
 */
export async function sealEdit(
  db: D1Database,
  sketchId: string,
  now: number,
  options: { readonly touch: boolean } = { touch: true }
): Promise<SealedEdit | null> {
  return sealOne(db, "", [sketchId, now], options.touch);
}

/**
 * 作品 1 件を、30 分保存が無ければ区切る。
 *
 * 作者がエディタを開いている間、Durable Object の alarm (60 秒ごと) が呼ぶ。読んでから
 * 書くと往復が増えるので、条件ごと UPDATE にしてある (区切る版が無ければ空振りする)。
 */
export async function sealEditIfIdle(
  db: D1Database,
  sketchId: string,
  cutoff: number,
  now: number
): Promise<SealedEdit | null> {
  return sealOne(
    db,
    `
                           AND ${idleSql("s", "?3")}`,
    [sketchId, now, cutoff],
    true
  );
}

/**
 * 30 分保存が無い作品をまとめて区切る。日次の Cron (取りこぼしの網) が呼ぶ。
 *
 * Durable Object が区切り損ねたもの (DO の書き込みが落ちた・この列ができる前に
 * 始まっていた編集の回) を区切る。作者がまだエディタを開いていても、30 分保存が無ければ
 * 区切ってよい (区切りの定義どおり)。前の版のコードが「届いたら区切る」予約にしたまま残した
 * 作品も、まだ区切っていないのでここで区切る。1 回に `limit` 件まで。
 */
export async function sealIdleEdits(
  db: D1Database,
  cutoff: number,
  now: number,
  limit: number
): Promise<SealedSketch[]> {
  const [sealed] = await db.batch<SealedRow>([
    db
      .prepare(
        `UPDATE sketches
            SET ${SEAL_ASSIGNMENTS}, updated_at = ?1
          WHERE id IN (SELECT s.id FROM sketches s
                        WHERE ${unsealedSql("s")} AND ${idleSql("s", "?2")}
                        LIMIT ?3)
            AND ${unsealedSql("sketches")}
          RETURNING id, published_revision, ${UNSYNCED_BY}`
      )
      .bind(now, cutoff, limit),
    db.prepare(
      `UPDATE gist_outbox SET urgent = 1
        WHERE urgent = 0
          AND EXISTS (SELECT 1 FROM sketches s
                       WHERE s.gist_id = gist_outbox.gist_id
                         AND s.published_revision = gist_outbox.revision)`
    ),
    db.prepare(
      `UPDATE gist_sync_state SET seal_revision = NULL
        WHERE seal_revision IS NOT NULL
          AND EXISTS (SELECT 1 FROM sketches s
                       WHERE s.gist_id = gist_sync_state.gist_id
                         AND s.published_revision IS s.current_revision)`
    ),
  ]);
  return (sealed?.results ?? []).flatMap(toSealed);
}
