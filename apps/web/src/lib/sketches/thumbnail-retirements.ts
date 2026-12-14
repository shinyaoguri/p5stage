/**
 * 差し替えで外れたサムネイルを、予定表 (`thumbnail_retirements`) から回収する
 * (#800 / #891 / ADR 0134)。
 *
 * サムネイルは作者が選んで登録する形になり、差し替えはめったに起きない。差し替えた瞬間に
 * 「外れた 1 枚を 30 日後に消す」行を D1 に積んでおくので、ここは期限の来た行を読むだけで
 * 済む (作品の総当たりも R2 の一覧も要らない — ADR 0036 の形が追いつかなかった #800 の答え)。
 *
 * 走るのは Cron からだけ (`worker.ts`)。1 回の起動の流れ。
 *
 * 1. 期限の来た行を古い順に `ROUND_LIMIT` 件、作品の今の状態と一緒に読む (1 クエリ)
 * 2. 行ごとに扱いを決める (`planRetirements`): まだ使われていれば期限を送る、作品が消えて
 *    いれば行だけ消す、それ以外は R2 から消す
 * 3. R2 の `delete(keys[])` が通ってから、消した行・行だけ消す行・送る行を 1 batch で書く。
 *    R2 で失敗したら消す行は残し (次の起動がやり直す)、行だけ消す行と送る行は書いて止める
 * 4. 読んだ件数が上限に満たないか、予算 (D1 のクエリ数・実時間) が尽きるまで繰り返す
 *
 * 続きの位置は持たない。扱った行は消えるか期限が先へ動くので、次の回の「期限の来た行」に
 * もう現れない。
 */

import { env } from "cloudflare:workers";

import { invalidateFiles } from "../http/read-cache";

import {
  type DueRetirement,
  planRetirements,
  retirementDueAt,
} from "./thumbnail-retirement-plan";

/**
 * 1 回で読む行の数。R2 の `delete(keys[])` が 1 回に受ける 1,000 件の半分にする — 消す
 * キーは JSON の配列 1 つで D1 に渡す (1 行 100 字ほど) ので、束縛値を大きくしすぎない。
 */
export const ROUND_LIMIT = 500;

/**
 * 1 起動で使う D1 のクエリ数の上限 (ADR 0047 の持ち分)。1 回は読み 1 と batch 1 の 2 なので、
 * 最大 10 回・5,000 行。差し替えは登録のときだけなので、ふつうは 1 回で尽きる。
 */
export const D1_BUDGET = 20;

/** 1 起動の実時間の目安 (ミリ秒)。入った回は終える。 */
export const TIME_BUDGET_MS = 30_000;

/** 回の上限と時計。テストが縮める。 */
export interface RetirementLimits {
  readonly roundLimit: number;
  readonly d1Budget: number;
  readonly timeBudgetMs: number;
  readonly clock: () => number;
}

const DEFAULT_LIMITS: RetirementLimits = {
  roundLimit: ROUND_LIMIT,
  d1Budget: D1_BUDGET,
  timeBudgetMs: TIME_BUDGET_MS,
  clock: () => Date.now(),
};

export interface ThumbnailRetirementReport {
  /** R2 から消した (行も消した) 数。 */
  readonly deleted: number;
  /** まだ使われていたので期限を送った数。 */
  readonly postponed: number;
  /** 作品が消えていた・読めなかったので行だけ消した数。 */
  readonly dropped: number;
  /** 回の数。 */
  readonly rounds: number;
  /** 使った D1 のクエリ数。 */
  readonly queries: number;
  /** 止めた理由。 */
  readonly stopped: "drained" | "budget" | "time" | "failed";
}

interface DueRow {
  readonly key: string;
  readonly sketch_id: string;
  readonly id: string | null;
  readonly deleted_at: number | null;
  readonly thumbnail_revision: string | null;
  readonly motion_thumbnail: string | null;
  readonly published_thumbnail_revision: string | null;
  readonly published_motion_thumbnail: string | null;
}

/** 期限の来た行を、作品の今の状態と一緒に古い順に読む。 */
async function readDue(
  db: D1Database,
  now: number,
  limit: number
): Promise<DueRetirement[]> {
  const { results } = await db
    .prepare(
      `SELECT r.key, r.sketch_id, s.id, s.deleted_at, s.thumbnail_revision,
              s.motion_thumbnail, s.published_thumbnail_revision,
              s.published_motion_thumbnail
         FROM thumbnail_retirements r
         LEFT JOIN sketches s ON s.id = r.sketch_id
        WHERE r.due_at <= ?
        ORDER BY r.due_at, r.key
        LIMIT ?`
    )
    .bind(now, limit)
    .all<DueRow>();

  return results.map((row) => ({
    key: row.key,
    sketchId: row.sketch_id,
    sketch:
      row.id === null
        ? null
        : {
            deleted: row.deleted_at !== null,
            thumbnailRevision: row.thumbnail_revision,
            motionThumbnail: row.motion_thumbnail,
            publishedThumbnailRevision: row.published_thumbnail_revision,
            publishedMotionThumbnail: row.published_motion_thumbnail,
          },
  }));
}

/**
 * 予定表を予算の内で回収する。D1 と R2 は呼び出し側が渡す (テストが偽物を渡す)。
 *
 * @param graceHours 期限を送るときの猶予 (E2E が縮める `THUMBNAIL_GC_GRACE_HOURS`)
 */
export async function collectThumbnailRetirements(
  db: D1Database,
  bucket: Pick<R2Bucket, "delete">,
  now: number,
  graceHours?: string,
  limits: RetirementLimits = DEFAULT_LIMITS
): Promise<ThumbnailRetirementReport> {
  const started = limits.clock();
  const postponeTo = retirementDueAt(now, graceHours);
  let deleted = 0;
  let postponed = 0;
  let dropped = 0;
  let rounds = 0;
  let queries = 0;
  let stopped: ThumbnailRetirementReport["stopped"] = "drained";

  for (;;) {
    if (queries + 2 > limits.d1Budget) {
      stopped = "budget";
      break;
    }
    if (limits.clock() - started >= limits.timeBudgetMs) {
      stopped = "time";
      break;
    }

    const rows = await readDue(db, now, limits.roundLimit);
    queries += 1;
    if (rows.length === 0) break;
    rounds += 1;

    const plan = planRetirements(rows);
    let removed = [...plan.drop];
    let failed = false;
    if (plan.delete.length > 0) {
      try {
        await bucket.delete([...plan.delete]);
        removed = [...removed, ...plan.delete];
      } catch {
        // 行を残す。次の起動が同じ行を選び直し、R2 の削除 (無いキーでも成功する) から
        // やり直す。
        failed = true;
      }
    }

    const writes: D1PreparedStatement[] = [];
    if (removed.length > 0) {
      writes.push(
        db
          .prepare(
            `DELETE FROM thumbnail_retirements
              WHERE key IN (SELECT value FROM json_each(?))`
          )
          .bind(JSON.stringify(removed))
      );
    }
    if (plan.postpone.length > 0) {
      writes.push(
        db
          .prepare(
            `UPDATE thumbnail_retirements SET due_at = ?
              WHERE key IN (SELECT value FROM json_each(?))`
          )
          .bind(postponeTo, JSON.stringify(plan.postpone))
      );
    }
    if (writes.length > 0) {
      await db.batch(writes);
      queries += 1;
    }

    if (!failed) deleted += plan.delete.length;
    postponed += plan.postpone.length;
    dropped += plan.drop.length;

    if (failed) {
      stopped = "failed";
      break;
    }
    if (rows.length < limits.roundLimit) break;
  }

  return { deleted, postponed, dropped, rounds, queries, stopped };
}

/** 回収を 1 回分走らせる (Cron)。 */
export async function runThumbnailRetirements(
  now: number
): Promise<ThumbnailRetirementReport> {
  // 設定は E2E 専用で `wrangler.jsonc` に無い (`thumbnail-gc.ts` と同じ読み方)。
  const values = env as unknown as Record<string, string | undefined>;
  const report = await collectThumbnailRetirements(
    env.DB,
    env.CONTENT,
    now,
    values.THUMBNAIL_GC_GRACE_HOURS
  );
  if (report.deleted > 0) await invalidateFiles();
  // 消したものは戻せないので、何をどれだけ消したかを必ず残す (ADR 0015 と同じ)。
  console.log(`thumbnail-retirements ${JSON.stringify(report)}`);
  return report;
}
