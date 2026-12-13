/**
 * 作品ごとに最新 N 版と「止めた版」だけを残し、それより古い版のコピーを片付ける
 * (#700 / ADR 0109 決定 2・5)。
 *
 * p5stage は版のコピー (R2 `gists/<gistId>/<rev>.json`) と台帳 (`gist_revisions` /
 * `blob_refs`) を無期限に持っていた (ADR 0016)。保存は実行のたびに走るので、量が版の数に
 * 比例し続ける。N より古い版は作者の Gist から取れる (#701) ので、ここで手放す。
 *
 * - **残す版**: 台帳の新しい方から N 版 (`REVISION_RETENTION`) と、止めた版 — 今の版
 *   (`current_revision`)・作品の顔 (`published_revision`)・スタジオに出した・加えた版
 *   (`studio_entries.added_revision`)。止めた版は N の外でも残す (主催が締切の時点の版を
 *   見るのは、作者が Gist を消した後でも止めない)
 * - **凍結した作品** (Gist が消えた — ADR 0026) は止めた版だけを残し、`gist_blobs` を落とす
 *   (決定 5)。Gist が無いので古い版はもう取れず、作品ページも過去の版を出さない。止めた版の
 *   `blob_refs` は残るので、そのアセットは回収されない
 * - **消す順は R2 → D1** (ADR 0015 / 0027)。台帳だけ消えてコピーが残ると、リビジョン台帳の
 *   バックフィルが拾い直す。逆 (コピーだけ消えて台帳が残る) なら、次の起動が消し直す
 * - 消す版の `blob_refs` は、消す前に `gist_blobs` へ写す。マイグレーション 0048 からデプロイ
 *   までの間に古い Worker が書いた参照は `blob_refs` にしか無く、写さずに消すとその版の
 *   アセットが回収される (ADR 0109 実装時の注記)
 * - 消す版を保存した月は、消す前に `gist_save_months` へ写す (#748)。プロフィールの年表の
 *   「手を入れた月」は版の保存時刻から作るので、写さずに消すとその月が年表から欠ける
 *
 * 走るのは日次の Cron からだけ。**保存の経路では消さない** — 保存の失敗と片付けの失敗を
 * 混ぜない (決定 2)。1 起動のクエリ数は ADR 0047 の予算に収める (D1 は約 1 + 1 +
 * 2 × `SKETCH_LIMIT` + 1、R2 は `SKETCH_LIMIT`)。
 */

import { env } from "cloudflare:workers";

import { readGcState, writeGcState } from "../assets/store";
import { tokyoDate } from "../users/activity";

import { revisionKey } from "./revision-store";
import { REVISION_RETENTION } from "./revision-view";

/** 1 起動で見る作品の数。 */
export const SKETCH_LIMIT = 50;

/** 1 作品について 1 起動で消す版の数。R2 の 1 回の削除 (1,000 件) に収める。 */
export const REVISION_LIMIT = 900;

/** `IN (...)` に並べる版の数。D1 の 1 文の束縛値 (100 個) に、Gist の ID の 1 個を足して収める。 */
const IN_CHUNK = 90;

/** 印の upsert 1 文に並べる月の数。1 行 3 個の束縛値で、D1 の 1 文の上限 (100 個) に収める。 */
const MONTH_CHUNK = 30;

/** 続きの位置 (`gc_state`)。最後まで片付け終えた作品の ID。 */
const CURSOR_KEY = "revision_retention_cursor";

/** 先頭から。どの作品 ID よりも前に並ぶ値。 */
const CURSOR_START = "";

/** 片付けを見に行く作品。 */
export interface RetentionCandidate {
  readonly id: string;
  readonly gistId: string;
  readonly currentRevision: string | null;
  readonly publishedRevision: string | null;
  /** Gist が消えて凍結しているか。 */
  readonly frozen: boolean;
}

/**
 * 台帳の行が止めた版かどうか (`r` は `gist_revisions`、`s` は `sketches` の別名)。
 * 候補の足切りと、消す版の選び出しの両方が使う。
 */
const PINNED = `(r.revision IS s.current_revision
             OR r.revision IS s.published_revision
             OR EXISTS (SELECT 1 FROM studio_entries e
                         WHERE e.sketch_id = s.id
                           AND e.added_revision = r.revision))`;

/**
 * 見に行く作品を、ID の順に `after` の続きから引く。
 *
 * - 削除した作品 (tombstone) は除く。あちらは `purge.ts` が Gist ごと消す
 * - 台帳が N 行を超える作品 (`LIMIT 1 OFFSET N` — 先頭 N + 1 行を索引で数えるだけ)
 * - 凍結した作品は、止めた版以外の行か `gist_blobs` の行が残っているもの
 *
 * 足切りは「消す版があるかもしれない」まで。N を超えた分がすべて止めた版なら、見に行って
 * 何も消さずに次へ進む (周回ごとに 1 回の空振りで済む)。
 */
export async function listRetentionCandidates(
  db: D1Database,
  after: string,
  limit: number
): Promise<RetentionCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.gist_id, s.current_revision, s.published_revision,
              s.gist_deleted_at
         FROM sketches s
        WHERE s.id > ?
          AND s.gist_id IS NOT NULL
          AND s.deleted_at IS NULL
          AND (EXISTS (SELECT 1 FROM gist_revisions r
                        WHERE r.gist_id = s.gist_id
                        LIMIT 1 OFFSET ?)
               OR (s.gist_deleted_at IS NOT NULL
                   AND (EXISTS (SELECT 1 FROM gist_blobs b
                                 WHERE b.gist_id = s.gist_id)
                        OR EXISTS (SELECT 1 FROM gist_revisions r
                                    WHERE r.gist_id = s.gist_id
                                      AND NOT ${PINNED}))))
        ORDER BY s.id
        LIMIT ?`
    )
    .bind(after, REVISION_RETENTION, limit)
    .all<{
      readonly id: string;
      readonly gist_id: string;
      readonly current_revision: string | null;
      readonly published_revision: string | null;
      readonly gist_deleted_at: number | null;
    }>();

  return results.map((row) => ({
    id: row.id,
    gistId: row.gist_id,
    currentRevision: row.current_revision,
    publishedRevision: row.published_revision,
    frozen: row.gist_deleted_at !== null,
  }));
}

/** 消す版。保存した時刻は年表の印 (`gist_save_months`) へ写すのに使う。 */
export interface ExpiredRevision {
  readonly revision: string;
  /** 台帳の `created_at` (p5stage がコピーを持った時刻)。 */
  readonly createdAt: number;
}

/**
 * 消す版を選ぶ。台帳の新しい方から `keep` 行 (凍結なら 0) の外で、止めた版でないもの。
 * 並びは台帳の時刻 (`listRevisions` と同じ) で、同じ時刻は SHA で決める。
 */
export async function listExpiredRevisions(
  db: D1Database,
  candidate: RetentionCandidate,
  limit: number
): Promise<ExpiredRevision[]> {
  const keep = candidate.frozen ? 0 : REVISION_RETENTION;
  const { results } = await db
    .prepare(
      `SELECT r.revision, r.created_at
         FROM gist_revisions r
         JOIN sketches s ON s.id = ?1
        WHERE r.gist_id = ?2
          AND r.revision NOT IN (
                SELECT k.revision FROM gist_revisions k
                 WHERE k.gist_id = ?2
                 ORDER BY k.created_at DESC, k.revision DESC
                 LIMIT ?3)
          AND NOT ${PINNED}
        ORDER BY r.created_at, r.revision
        LIMIT ?4`
    )
    .bind(candidate.id, candidate.gistId, keep, limit)
    .all<{ readonly revision: string; readonly created_at: number }>();

  return results.map((row) => ({
    revision: row.revision,
    createdAt: row.created_at,
  }));
}

/**
 * 消す版を、保存した月 (東京の暦) ごとの最後の保存にまとめる。年表の月の切り方
 * (`activity.ts`) と同じ暦で切る。
 */
export function lastSaveByMonth(
  expired: readonly ExpiredRevision[]
): { readonly month: string; readonly lastSavedAt: number }[] {
  const byMonth = new Map<string, number>();
  for (const { createdAt } of expired) {
    const month = tokyoDate(createdAt).slice(0, 7);
    byMonth.set(month, Math.max(byMonth.get(month) ?? createdAt, createdAt));
  }
  return [...byMonth].map(([month, lastSavedAt]) => ({ month, lastSavedAt }));
}

/**
 * 台帳を片付ける (1 batch = 1 クエリ)。R2 のコピーを消した後に呼ぶ。
 *
 * 版ごとの参照 (`blob_refs`) は消す前に `gist_blobs` へ写す。凍結した作品は写さずに
 * `gist_blobs` を落とす (Gist から古い版を取ることはもう無い)。
 *
 * 消す版を保存した月は、凍結の有無によらず `gist_save_months` へ写す (#748)。同じ batch
 * なので、台帳から消えたのに印が無い、は起きない。印はその月の最後の保存を持つ
 * (古い版から順に消すので、後の起動ほど遅い時刻が来るが、順に頼らず大きい方を残す)。
 */
export async function forgetRevisions(
  db: D1Database,
  candidate: RetentionCandidate,
  expired: readonly ExpiredRevision[]
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  const months = lastSaveByMonth(expired);
  for (let index = 0; index < months.length; index += MONTH_CHUNK) {
    const chunk = months.slice(index, index + MONTH_CHUNK);
    statements.push(
      db
        .prepare(
          `INSERT INTO gist_save_months (gist_id, month, last_saved_at)
           VALUES ${chunk.map(() => "(?, ?, ?)").join(", ")}
           ON CONFLICT (gist_id, month) DO UPDATE
             SET last_saved_at = MAX(last_saved_at, excluded.last_saved_at)`
        )
        .bind(
          ...chunk.flatMap((mark) => [
            candidate.gistId,
            mark.month,
            mark.lastSavedAt,
          ])
        )
    );
  }
  const revisions = expired.map((entry) => entry.revision);
  for (let index = 0; index < revisions.length; index += IN_CHUNK) {
    const chunk = revisions.slice(index, index + IN_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    if (!candidate.frozen) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO gist_blobs (gist_id, sha256)
             SELECT DISTINCT gist_id, sha256 FROM blob_refs
              WHERE gist_id = ? AND revision IN (${placeholders})`
          )
          .bind(candidate.gistId, ...chunk)
      );
    }
    statements.push(
      db
        .prepare(
          `DELETE FROM blob_refs
            WHERE gist_id = ? AND revision IN (${placeholders})`
        )
        .bind(candidate.gistId, ...chunk),
      db
        .prepare(
          `DELETE FROM gist_revisions
            WHERE gist_id = ? AND revision IN (${placeholders})`
        )
        .bind(candidate.gistId, ...chunk)
    );
  }
  if (candidate.frozen) {
    statements.push(
      db
        .prepare(`DELETE FROM gist_blobs WHERE gist_id = ?`)
        .bind(candidate.gistId)
    );
  }
  if (statements.length > 0) await db.batch(statements);
}

/** 1 作品分を片付ける。消した版の数と、まだ残っているかを返す。失敗したら投げる。 */
async function retainSketch(
  db: D1Database,
  bucket: R2Bucket,
  candidate: RetentionCandidate
): Promise<{ readonly removed: number; readonly more: boolean }> {
  const expired = await listExpiredRevisions(db, candidate, REVISION_LIMIT);
  if (expired.length > 0) {
    // R2 → D1 の順。R2 で投げたら台帳は触らない (次の周回がやり直す)。
    await bucket.delete(
      expired.map(({ revision }) => revisionKey(candidate.gistId, revision))
    );
  }
  // 凍結した作品は、消す版が無くても `gist_blobs` を落とす。
  if (expired.length > 0 || candidate.frozen) {
    await forgetRevisions(db, candidate, expired);
  }
  return { removed: expired.length, more: expired.length >= REVISION_LIMIT };
}

export interface RetentionReport {
  /** 見に行った作品の数。 */
  readonly scanned: number;
  /** 消した版の数。 */
  readonly removed: number;
  /** 失敗した作品の数。次の周回がやり直す。 */
  readonly failed: number;
  /** 最後の作品まで見終えたか。見終えたら次の起動は先頭から。 */
  readonly wrapped: boolean;
}

/** 片付けを 1 回分走らせる。D1 と R2 は引数で受ける (テストが偽物を渡す)。 */
export async function retainRevisions(
  db: D1Database,
  bucket: R2Bucket,
  now: number
): Promise<RetentionReport & { readonly sketches: readonly string[] }> {
  const after = (await readGcState(db, CURSOR_KEY)) ?? CURSOR_START;
  const candidates = await listRetentionCandidates(db, after, SKETCH_LIMIT);

  let removed = 0;
  let failed = 0;
  let cursor = after;
  let stopped = false;
  const touched: string[] = [];
  for (const candidate of candidates) {
    try {
      const result = await retainSketch(db, bucket, candidate);
      removed += result.removed;
      if (result.removed > 0) touched.push(candidate.id);
      if (result.more) {
        // まだ残っている。位置をこの作品の手前に留め、次の起動が同じ作品から続ける。
        stopped = true;
        break;
      }
    } catch {
      // 1 件の失敗で残りを止めない。位置は進めるが、周回が戻ってきたときにやり直す。
      failed += 1;
    }
    cursor = candidate.id;
  }

  // 上限まで引けて最後まで進んだなら続きがある。引けなかったなら最後まで見たので先頭へ。
  const next =
    stopped || candidates.length >= SKETCH_LIMIT ? cursor : CURSOR_START;
  await writeGcState(db, CURSOR_KEY, next, now);

  return {
    scanned: candidates.length,
    removed,
    failed,
    wrapped: next === CURSOR_START,
    sketches: touched,
  };
}

/** 片付けを 1 回分走らせる (Cron)。 */
export async function runRevisionRetention(
  now: number
): Promise<RetentionReport> {
  const { sketches, ...report } = await retainRevisions(
    env.DB,
    env.CONTENT,
    now
  );
  // 消したものは戻せないので、何をどれだけ消したかを必ず残す (ADR 0015 と同じ)。
  console.log(`revision-retention ${JSON.stringify({ ...report, sketches })}`);
  return report;
}
