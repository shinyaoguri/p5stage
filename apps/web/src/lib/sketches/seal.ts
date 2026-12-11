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
 * **どれも 1 文の UPDATE で冪等。** 区切っていない版が無ければ何も書かない。
 * 同じ作品を 2 か所 (DO と Cron) から同時に区切っても、後の方は空振りする。
 */

/**
 * 区切りを付ける条件 (編集中の版がある)。部分索引 `sketches_unsealed` と同じ式。
 *
 * 削除した作品 (tombstone) は `current_revision` を外すので当たらない。凍結した作品は
 * 区切る — Gist が消えても、それまでに保存した版は作者のもので、伏せたまま残す理由が無い。
 */
const UNSEALED_SQL = `current_revision IS NOT NULL
          AND published_revision IS NOT current_revision`;

/**
 * 区切りで書く列。`sealed_through` は**区切った版が台帳に載った時刻**を写す — 時計で
 * 書くと、保存の Worker と区切りの Durable Object の時計のずれで、区切った後に載った版を
 * 見せたり、区切った版を伏せたりしうる。台帳の行が無いことは無い (版は台帳へ載ってから
 * 配信の版になる — `publishRevision`) が、無ければ前の値を残す。
 *
 * サムネイルは作者の最新の 1 枚を顔に写す。最新の版のサムネイルがまだ届いていなければ、
 * 前の版の 1 枚が顔に残り、届いたときに `setThumbnailRevision` が顔も進める。
 *
 * 一覧に載せない理由も、作者の最新の判定を顔に写す (#704)。一覧はこちらを見るので、
 * 編集の回の途中の版の中身で、顔が一覧に載ったり消えたりしない。
 */
const SEAL_ASSIGNMENTS = `published_revision = current_revision,
              sealed_through = COALESCE(
                (SELECT r.created_at FROM gist_revisions r
                  WHERE r.gist_id = sketches.gist_id
                    AND r.revision = sketches.current_revision),
                sealed_through),
              published_thumbnail_revision = thumbnail_revision,
              published_thumbnail_layout = thumbnail_layout,
              published_motion_thumbnail = motion_thumbnail,
              published_listing_hold = listing_hold`;

/** 区切った作品と、新しい顔の版。 */
export interface SealedSketch {
  readonly id: string;
  readonly revision: string;
}

/**
 * 作品の編集の回に区切りを付ける。区切ったら新しい顔の版を、区切る版が無ければ null を返す。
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
): Promise<string | null> {
  const row = await db
    .prepare(
      `UPDATE sketches
          SET ${SEAL_ASSIGNMENTS}${options.touch ? ", updated_at = ?" : ""}
        WHERE id = ? AND ${UNSEALED_SQL}
        RETURNING published_revision`
    )
    .bind(...(options.touch ? [now, sketchId] : [sketchId]))
    .first<{ published_revision: string | null }>();
  return row?.published_revision ?? null;
}

/**
 * 30 分保存が無い (区切っていない版のうち、いちばん新しい版が `cutoff` より前に台帳へ
 * 載った) という条件。`s` は `sketches` の別名。
 */
const IDLE_SQL = `s.current_revision IS NOT NULL
             AND s.published_revision IS NOT s.current_revision
             AND NOT EXISTS (
               SELECT 1 FROM gist_revisions r
                WHERE r.gist_id = s.gist_id AND r.created_at > ?)`;

/**
 * 30 分保存が無い作品をまとめて区切る。日次の Cron (取りこぼしの網) が呼ぶ。
 * 区切った作品を返す。
 *
 * Durable Object が区切り損ねたもの (DO の書き込みが落ちた・この列ができる前に
 * 始まっていた編集の回) を区切る。作者がまだエディタを開いていても、30 分保存が無ければ
 * 区切ってよい (区切りの定義どおり)。
 */
export async function sealIdleEdits(
  db: D1Database,
  cutoff: number,
  now: number,
  limit: number
): Promise<SealedSketch[]> {
  const { results } = await db
    .prepare(
      `UPDATE sketches
          SET ${SEAL_ASSIGNMENTS}, updated_at = ?
        WHERE id IN (SELECT s.id FROM sketches s WHERE ${IDLE_SQL} LIMIT ?)
          AND ${UNSEALED_SQL}
        RETURNING id, published_revision`
    )
    .bind(now, cutoff, limit)
    .all<{ id: string; published_revision: string | null }>();
  return results.flatMap((row) =>
    row.published_revision === null
      ? []
      : [{ id: row.id, revision: row.published_revision }]
  );
}

/**
 * 作品 1 件を、30 分保存が無ければ区切る。区切ったら新しい顔の版を返す。
 *
 * 作者がエディタを開いている間、Durable Object の alarm (60 秒ごと) が呼ぶ。読んでから
 * 書くと 2 往復になるので、条件ごと 1 文の UPDATE にしてある (区切る版が無ければ空振り)。
 */
export async function sealEditIfIdle(
  db: D1Database,
  sketchId: string,
  cutoff: number,
  now: number
): Promise<string | null> {
  const row = await db
    .prepare(
      `UPDATE sketches
          SET ${SEAL_ASSIGNMENTS}, updated_at = ?
        WHERE id = ?
          AND EXISTS (SELECT 1 FROM sketches s WHERE s.id = sketches.id AND ${IDLE_SQL})
        RETURNING published_revision`
    )
    .bind(now, sketchId, cutoff)
    .first<{ published_revision: string | null }>();
  return row?.published_revision ?? null;
}
