/**
 * リビジョンの台帳 (Phase 4-1 / ADR 0016)。
 *
 * `revision-store.ts` (R2) と対になる D1 側。あちらが**中身**を持ち、こちらは
 * **どの版が存在するか**を持つ。R2 のキーは `gists/<gistId>/<revision>.json` なので、
 * 台帳の主体も作品ではなく Gist にしてある (配られる実体と同じ単位で数える)。
 *
 * 作品から引くときは `sketches.gist_id` を経由する。切り離しを廃止したので
 * (ADR 0026) 作品と Gist は生涯 1 対 1 で、Gist の台帳がそのまま作品の履歴になる。
 * 過去に切り離された作品は `gist_id` が NULL のままなので、旧 Gist の版は引けない。
 * どの作品からも引けない Gist の行は Cron が回収する (`orphan-gists.ts` — ADR 0027)。
 */

import { notHiddenSql } from "./hidden-sessions";
import { notReplacedSql } from "./revision-aliases";
import {
  RECENT_RETENTION_LIMIT,
  recentSince,
  REVISION_RETENTION,
} from "./revision-view";

/** 台帳の 1 行。 */
export interface RevisionEntry {
  readonly revision: string;
  /**
   * **p5stage がコピーを持った時刻**。GitHub のコミット時刻ではない (ADR 0016)。
   * 作者が GitHub 側で直接編集した分は、再検証で気付いた時刻になる。
   */
  readonly createdAt: number;
  /**
   * 作者の端末で実行した時刻 (#913)。分からなければ null。**見せるためだけの値**で、並びと公開の境は
   * `createdAt` で決める。
   */
  readonly ranAt?: number | null;
}

interface RevisionRow {
  readonly revision: string;
  readonly created_at: number;
  readonly ran_at: number | null;
}

function toEntry(row: RevisionRow): RevisionEntry {
  return {
    revision: row.revision,
    createdAt: row.created_at,
    ranAt: row.ran_at,
  };
}

/**
 * 履歴に見せる時刻。まとめて受け取った版は `createdAt` がほとんど同じになるので、実行した時刻が
 * あればそちらを見せる。
 */
export function shownAt(
  entry: Pick<RevisionEntry, "createdAt" | "ranAt">
): number {
  return entry.ranAt ?? entry.createdAt;
}

/**
 * 素材の参照の行を、直前の版と共用するか決める式。共用するなら行を持つ版 (持ち主)、
 * しないなら NULL (自分が持ち主 — ADR 0145 決定 4)。`?1` が Gist、`?2` が載せる版、
 * `?4` が素材の sha256 の配列 (重複なし・1 件以上)。
 *
 * 直前の版は、書く時点で台帳にある最も新しい行。その版も共用しているなら、その持ち主を
 * 引き継ぐ (鎖にしない)。共用するのは、持ち主の行が `?4` と過不足なく等しいときだけで、
 * 行の足りない版 (書きかけ・バックフィル前) は件数で外れる。
 *
 * 持ち主が自分になるのは、台帳から片付いた版がもう一度来たとき (指している版が残っていて
 * 行も残っている)。自分を指さずに NULL にする。
 */
const SHARED_OWNER = `(
  SELECT NULLIF(p.owner, ?2)
    FROM (SELECT COALESCE(v.refs_revision, v.revision) AS owner
            FROM gist_revisions v
           WHERE v.gist_id = ?1
           ORDER BY v.created_at DESC, v.revision DESC
           LIMIT 1) AS p
   WHERE (SELECT COUNT(*) = json_array_length(?4)
             AND SUM(r.sha256 IN (SELECT value FROM json_each(?4))) = COUNT(*)
            FROM blob_refs r
           WHERE r.gist_id = ?1 AND r.revision = p.owner))`;

/**
 * 版を、それが使う素材の参照と一緒に台帳へ載せる。
 *
 * 呼ぶのは**中身を R2 へ書けた後**だけ (`storeRevision`)。台帳が意味するのは
 * 「配れるスナップショットがある」ことなので、コピーの無い版を載せると一覧から
 * 開けない行が並ぶ。
 *
 * 素材の組み合わせが直前の版と同じなら `blob_refs` の行を書かず、行を持つ版を
 * `refs_revision` で指す (#910 / ADR 0145)。**比べる・版の行・参照の行を 1 つの batch
 * (トランザクション) で決める。** 分けると、比べた後に片付け (`forgetRevisions`) が持ち主の
 * 行を消す隙間ができる。1 つなので、台帳に版だけがあって参照が無い状態も残らない。
 * 素材は JSON の配列 1 つで渡し、文の数と束縛値を素材の数に比例させない。
 *
 * 二度目以降は何も起きない。`created_at` を更新しないのは、並び順が**最初に
 * 現れた順**であってほしいため (閲覧時の埋め合わせで同じ版がもう一度通る)。
 * `refs_revision` も最初に決めた値のまま。参照の行は、既にある版の行が NULL なら
 * (共用を始める前に載った版など) 自分の分を書き、持ち主を指していれば書かない。
 *
 * `gist_blobs` は共用する版でも書く。古い版の実体を守る台帳で (ADR 0109 決定 4)、
 * 既にあれば書き込みは増えない。
 */
export async function recordRevision(
  db: D1Database,
  gistId: string,
  revision: string,
  digests: readonly string[],
  now: number
): Promise<void> {
  await db.batch(recordRevisionStatements(db, gistId, revision, digests, now));
}

/** 台帳の行に添えるもの。どれも、版が初めて載るときにだけ書く。 */
export interface RevisionDetail {
  /** 保存の ID (#1228)。 */
  readonly saveId?: string | null;
  /** 作者の端末で実行した時刻 (#913)。履歴に見せるためだけに使う。 */
  readonly ranAt?: number | null;
  /** 中身の入っている組 (#913 / `revision-store.ts`)。null なら版ごとのコピー。 */
  readonly pack?: string | null;
}

/**
 * `recordRevision` の文。ほかの書き込みと 1 つの batch にまとめるときに使う (#1183)。
 * `now` は台帳の時刻で、付け直した版では旧い版の時刻を渡す。
 */
export function recordRevisionStatements(
  db: D1Database,
  gistId: string,
  revision: string,
  digests: readonly string[],
  now: number,
  detail: RevisionDetail = {}
): D1PreparedStatement[] {
  const extra = [
    detail.saveId ?? null,
    detail.ranAt ?? null,
    detail.pack ?? null,
  ];
  // 素材の無い版は共用しない。行が 0 の版は「素材が無い」と「まだ記録していない」を
  // 区別できない。直前の版も読まずに済む。
  if (digests.length === 0) {
    return [
      db
        .prepare(
          `INSERT OR IGNORE INTO gist_revisions
             (gist_id, revision, created_at, save_id, ran_at, pack)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(gistId, revision, now, ...extra),
    ];
  }

  const list = JSON.stringify([...new Set(digests)]);
  return [
    db
      .prepare(
        `INSERT OR IGNORE INTO gist_revisions
           (gist_id, revision, created_at, refs_revision, save_id, ran_at, pack)
         VALUES (?1, ?2, ?3, ${SHARED_OWNER}, ?5, ?6, ?7)`
      )
      .bind(gistId, revision, now, list, ...extra),
    db
      .prepare(
        `INSERT OR IGNORE INTO blob_refs (gist_id, revision, sha256, created_at)
         SELECT v.gist_id, v.revision, j.value, ?3
           FROM gist_revisions v, json_each(?4) AS j
          WHERE v.gist_id = ?1 AND v.revision = ?2 AND v.refs_revision IS NULL`
      )
      .bind(gistId, revision, now, list),
    db
      .prepare(
        `INSERT OR IGNORE INTO gist_blobs (gist_id, sha256)
         SELECT ?1, value FROM json_each(?2)`
      )
      .bind(gistId, list),
  ];
}

/** 1 回のクエリに束ねる件数 (バックフィル用)。 */
const RECORD_CHUNK = 50;

/**
 * まとめて載せる (バックフィル用 — `revision-backfill.ts`)。
 *
 * 1 件ずつ送ると、R2 の走査 1 バッチ分で D1 へのクエリが同じ数だけ並ぶ。
 * Cron の持ち時間はそれで埋まってしまうので、束ねて投げる。
 */
export async function recordRevisions(
  db: D1Database,
  entries: readonly {
    readonly gistId: string;
    readonly revision: string;
    readonly createdAt: number;
  }[]
): Promise<void> {
  for (let index = 0; index < entries.length; index += RECORD_CHUNK) {
    const chunk = entries.slice(index, index + RECORD_CHUNK);
    await db.batch(
      chunk.map((entry) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO gist_revisions (gist_id, revision, created_at)
             VALUES (?, ?, ?)`
          )
          .bind(entry.gistId, entry.revision, entry.createdAt)
      )
    );
  }
}

/**
 * 新しい順に引く。
 *
 * 件数を必ず絞る。作者は実行のたびに保存するので (debounce 1.5 秒) 行は伸び続け、
 * **先に困るのは記録ではなく表示**になる (ADR 0016)。
 *
 * 付け直された旧い版は並べない (#1183)。同じ時刻で新しい版の行がある。
 *
 * `hiddenOf` に作品の ID を渡すと、その作品の引っ込めた回の版も外す (#1499)。作者以外に見せる一覧は
 * 必ず渡す。
 */
export async function listRevisions(
  db: D1Database,
  gistId: string,
  limit: number,
  visibleThrough?: number | null,
  hiddenOf?: string
): Promise<RevisionEntry[]> {
  // 作者以外に並べるのは、編集の回の区切りまでに載った版だけ (#679 / ADR 0108)。
  // `undefined` は絞らない (作者・スタジオの差分)。null は区切りが一度も付いていない。
  if (visibleThrough === null) return [];
  const { results } = await db
    .prepare(
      `SELECT revision, created_at, ran_at
         FROM gist_revisions
        WHERE gist_id = ?1 AND created_at <= ?2
          AND ${notReplacedSql("gist_revisions")}
          AND (?4 IS NULL
               OR ${notHiddenSql("?4", "gist_revisions.revision", "gist_revisions.created_at")})
        ORDER BY created_at DESC
        LIMIT ?3`
    )
    .bind(
      gistId,
      visibleThrough ?? Number.MAX_SAFE_INTEGER,
      limit,
      hiddenOf ?? null
    )
    .all<RevisionRow>();

  return results.map(toEntry);
}

/**
 * 台帳の窓 (`recentSince` のコメント) を新しい順に引く (#701・#914)。先頭から途切れずに持っている
 * 範囲で、この外の台帳の行は飛び飛びに残った止めた版かもしれない。
 *
 * 窓の広さは、片付け (`revision-retention.ts`) と同じく付け直された旧い版も含めた行で数え、
 * 並べるときに旧い版を除く。
 */
export async function listHeldRevisions(
  db: D1Database,
  gistId: string,
  now: number
): Promise<RevisionEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT revision, created_at, ran_at
         FROM (SELECT gist_id, revision, created_at, ran_at,
                      ROW_NUMBER() OVER (ORDER BY created_at DESC, revision DESC) AS place
                 FROM gist_revisions
                WHERE gist_id = ?1
                ORDER BY created_at DESC, revision DESC
                LIMIT ?2) AS w
        WHERE (place <= ?3 OR created_at >= ?4)
          AND ${notReplacedSql("w")}
        ORDER BY place`
    )
    .bind(gistId, RECENT_RETENTION_LIMIT, REVISION_RETENTION, recentSince(now))
    .all<RevisionRow>();

  return results.map(toEntry);
}

/**
 * `oldest` より古い版が、これまで 1 つも無かったか (#914)。
 *
 * 片付けは消す版の月を同じ batch で `gist_save_months` に残すので、印が無く、台帳にもこれより古い行が
 * 無ければ、この Gist は `oldest` から始まっている。Gist が p5stage の外で先に作られた作品と、印が
 * できる前に片付いた作品では言えない (`older-revisions.ts` の `LEDGER_COMPLETE_SINCE`)。
 */
export async function startsAtRevision(
  db: D1Database,
  gistId: string,
  oldest: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS older
        WHERE EXISTS (SELECT 1 FROM gist_save_months WHERE gist_id = ?1)
           OR EXISTS (SELECT 1 FROM gist_revisions r
                       WHERE r.gist_id = ?1
                         AND (r.created_at, r.revision) < (
                               SELECT b.created_at, b.revision FROM gist_revisions b
                                WHERE b.gist_id = ?1 AND b.revision = ?2)
                         AND ${notReplacedSql("r")})`
    )
    .bind(gistId, oldest)
    .first();
  return row === null;
}

/**
 * その版がこの Gist のものか確かめる。
 *
 * `?rev=` は URL から来る値なので、**R2 を引く前にここを通す** (ADR 0016)。
 * 台帳を見ずに引きに行くと、コピーの無い版が配信の埋め合わせ経路 (GitHub) に
 * 落ちてしまう。
 */
export async function findRevision(
  db: D1Database,
  gistId: string,
  revision: string
): Promise<RevisionEntry | null> {
  const row = await db
    .prepare(
      `SELECT revision, created_at, ran_at
         FROM gist_revisions
        WHERE gist_id = ? AND revision = ?`
    )
    .bind(gistId, revision)
    .first<RevisionRow>();

  return row === null ? null : toEntry(row);
}
