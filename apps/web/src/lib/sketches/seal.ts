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
 * **作品の顔は Gist にある版に限る** (#908 の決定 2 / #1017)。Gist へ後から送る作品
 * (`gist-outbox.ts`) で、作者の最新がまだ控えにある (Gist に届いていない) ときは区切らず、その版を
 * 「届いたら区切る」予約 (`gist_sync_state.seal_revision`) にして急ぎの印を付ける。届いた時点で
 * 送り手が区切る (`completeSync`)。呼び出し側は、予約になったら作者の送り手を急ぎで起こす。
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

/** 作者の最新がまだ Gist に届いていない (控えにある)。 */
function unsyncedSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM gist_outbox o
                   WHERE o.gist_id = ${alias}.gist_id
                     AND o.revision = ${alias}.current_revision)`;
}

/** 作者の最新を、もう「届いたら区切る」予約にしてある。 */
function reservedSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM gist_sync_state t
                   WHERE t.gist_id = ${alias}.gist_id
                     AND t.seal_revision = ${alias}.current_revision)`;
}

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

/** 区切った作品と、新しい顔の版。 */
export interface SealedSketch {
  readonly id: string;
  readonly revision: string;
}

/**
 * 区切りの結果。
 *
 * - `sealed`: 区切った。`revision` が新しい顔の版
 * - `deferred`: 作者の最新がまだ Gist に無いので、届いたら区切る予約にした。`userId` (作者) の
 *   送り手を急ぎで起こす (`wakeGistSync`)
 * - null: 区切る版が無い (条件に当たらなかった)
 */
export type SealResult =
  | { readonly kind: "sealed"; readonly revision: string }
  | { readonly kind: "deferred"; readonly userId: number }
  | null;

/**
 * 作品 1 件の区切り。`condition` は `s` (作品) についての追加の条件。`values` は `?1` が作品の ID、
 * `?2` が時刻、`?3` 以降は `condition` が使う。区切る文・予約の文・急ぎの印の文を 1 つの batch (トランザクション) で流す。
 * 区切る文と予約の文の条件は「作者の最新が控えにあるか」で排他で、どちらか片方しか当たらない。
 */
async function sealOne(
  db: D1Database,
  condition: string,
  values: readonly unknown[],
  touch: boolean
): Promise<SealResult> {
  const statement = (sql: string) => bindUsed(db.prepare(sql), sql, values);
  const [sealed, deferred] = await db.batch<{
    published_revision?: string | null;
    user_id?: number;
  }>([
    statement(
      `UPDATE sketches
          SET ${SEAL_ASSIGNMENTS}${touch ? ", updated_at = ?2" : ""}
        WHERE id = ?1
          AND EXISTS (SELECT 1 FROM sketches s
                       WHERE s.id = sketches.id AND ${unsealedSql("s")}
                         AND NOT ${unsyncedSql("s")}${condition})
        RETURNING published_revision`
    ),
    statement(
      `UPDATE gist_sync_state
          SET seal_revision = (SELECT s.current_revision FROM sketches s WHERE s.id = ?1),
              updated_at = ?2
        WHERE gist_id = (SELECT s.gist_id FROM sketches s
                          WHERE s.id = ?1 AND ${unsealedSql("s")}
                            AND ${unsyncedSql("s")}${condition})
        RETURNING user_id`
    ),
    statement(
      `UPDATE gist_outbox SET urgent = 1
        WHERE urgent = 0
          AND (gist_id, revision) IN (
            SELECT t.gist_id, t.seal_revision FROM gist_sync_state t
              JOIN sketches s ON s.gist_id = t.gist_id
             WHERE s.id = ?1)`
    ),
  ]);
  const revision = sealed?.results[0]?.published_revision ?? null;
  if (revision !== null) return { kind: "sealed", revision };
  const userId = deferred?.results[0]?.user_id;
  return userId === undefined ? null : { kind: "deferred", userId };
}

/**
 * 作品の編集の回に区切りを付ける。
 *
 * `touch` なら一覧の並び (`updated_at`) も進める。エディタの保存は並びを動かさないので
 * (`files.ts`)、編集の回が終わって顔が変わった時点で「最後に手を入れた」ことにする。
 * 取り込み・再検証などエディタの外で版が進んだ経路は、今までどおり並びを動かさない。
 *
 * 予約は、もう予約してある版でも書き直して `deferred` を返す (作者が区切りを示した操作なので、
 * 送り手を必ず起こす)。
 */
export async function sealEdit(
  db: D1Database,
  sketchId: string,
  now: number,
  options: { readonly touch: boolean } = { touch: true }
): Promise<SealResult> {
  return sealOne(db, "", [sketchId, now], options.touch);
}

/**
 * 作品 1 件を、30 分保存が無ければ区切る。
 *
 * 作者がエディタを開いている間、Durable Object の alarm (60 秒ごと) が呼ぶ。読んでから
 * 書くと往復が増えるので、条件ごと UPDATE にしてある (区切る版が無ければ空振りする)。
 * もう予約してある版は予約し直さない (60 秒ごとに送り手を起こさない)。
 */
export async function sealEditIfIdle(
  db: D1Database,
  sketchId: string,
  cutoff: number,
  now: number
): Promise<SealResult> {
  return sealOne(
    db,
    `
                           AND ${idleSql("s", "?3")} AND NOT ${reservedSql("s")}`,
    [sketchId, now, cutoff],
    true
  );
}

/** まとめて区切った結果。 */
export interface IdleSealBatch {
  readonly sealed: readonly SealedSketch[];
  /** 届いたら区切る予約にした作品の作者 (重なりうる)。送り手を急ぎで起こす。 */
  readonly deferredUsers: readonly number[];
}

/**
 * 30 分保存が無い作品をまとめて区切る。日次の Cron (取りこぼしの網) が呼ぶ。
 *
 * Durable Object が区切り損ねたもの (DO の書き込みが落ちた・この列ができる前に
 * 始まっていた編集の回) を区切る。作者がまだエディタを開いていても、30 分保存が無ければ
 * 区切ってよい (区切りの定義どおり)。区切る文と予約の文は、それぞれ `limit` 件まで。
 */
export async function sealIdleEdits(
  db: D1Database,
  cutoff: number,
  now: number,
  limit: number
): Promise<IdleSealBatch> {
  const [sealed, deferred] = await db.batch<{
    id?: string;
    published_revision?: string | null;
    user_id?: number;
  }>([
    db
      .prepare(
        `UPDATE sketches
            SET ${SEAL_ASSIGNMENTS}, updated_at = ?1
          WHERE id IN (SELECT s.id FROM sketches s
                        WHERE ${unsealedSql("s")} AND ${idleSql("s", "?2")}
                          AND NOT ${unsyncedSql("s")}
                        LIMIT ?3)
            AND ${unsealedSql("sketches")}
          RETURNING id, published_revision`
      )
      .bind(now, cutoff, limit),
    db
      .prepare(
        `UPDATE gist_sync_state
            SET seal_revision = (SELECT s.current_revision FROM sketches s
                                  WHERE s.gist_id = gist_sync_state.gist_id),
                updated_at = ?1
          WHERE gist_id IN (SELECT s.gist_id FROM sketches s
                             WHERE ${unsealedSql("s")} AND ${idleSql("s", "?2")}
                               AND ${unsyncedSql("s")} AND NOT ${reservedSql("s")}
                             LIMIT ?3)
          RETURNING user_id`
      )
      .bind(now, cutoff, limit),
    db.prepare(
      `UPDATE gist_outbox SET urgent = 1
        WHERE urgent = 0
          AND (gist_id, revision) IN (
            SELECT t.gist_id, t.seal_revision FROM gist_sync_state t
             WHERE t.seal_revision IS NOT NULL)`
    ),
  ]);
  return {
    sealed: (sealed?.results ?? []).flatMap((row) =>
      row.id === undefined ||
      row.published_revision === null ||
      row.published_revision === undefined
        ? []
        : [{ id: row.id, revision: row.published_revision }]
    ),
    deferredUsers: (deferred?.results ?? []).flatMap((row) =>
      row.user_id === undefined ? [] : [row.user_id]
    ),
  };
}
