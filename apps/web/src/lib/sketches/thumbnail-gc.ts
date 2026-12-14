/**
 * 生きている作品の、古い版のサムネイルを回収する (#189 / ADR 0036)。
 *
 * サムネイルは保存のたびに `thumbs/<sketchId>/<revision>.png` として 1 枚ずつ増えていた
 * (ADR 0019)。作品が指すのは `sketches.thumbnail_revision` の 1 枚だけで、それより
 * 古い版はどこからも使われない。作品ごと消える場合 (`purge.ts`) のほかに消す道が
 * 無かった分を、ここが受け持つ。
 *
 * サムネイルを作者が登録する形にしてからは (ADR 0134)、差し替えで外れた 1 枚は予定表から
 * `thumbnail-retirements.ts` が回収する。ここは予定表を知らない以前の 1 枚のために当面残し、
 * 1 周を終えたら取り除く。
 *
 * 走るのは Cron からだけ (`worker.ts`)。**保存の経路には何も足さない** — 置き換わった
 * 時刻は「次の 1 枚が R2 に上がった時刻」として既に残っているので、マークを書く必要が無い。
 *
 * 1 回の起動の流れ。
 *
 * 1. 続きの位置 (`gc_state`) から、作品を ID の順に `SKETCH_LIMIT` 件引く。引くのは
 *    今の 1 枚があり、猶予より前の版を 2 つ以上持つ作品だけ
 * 2. 作品ごとに R2 の `thumbs/<sketchId>/` を一覧し、消す版を決める (`planSketchThumbnailGc`)
 * 3. 消して、続きの位置を進める。最後まで行ったら先頭へ戻る
 *
 * 台帳を持たないので、アセットの回収にある「R2 → D1 の順」の心配が無い。途中で
 * 切れても、次の起動が同じ位置からやり直すだけ (R2 の削除は何度やっても同じ結果)。
 *
 * 動くサムネイル (#268 / ADR 0042) も同じ前置きに並ぶ。**静止画と動画は別々に判定する**
 * — 今の 1 枚が違う (`thumbnail_revision` と `motion_thumbnail`) うえ、置き換わった
 * 時刻は「同じ種別の次の 1 枚が上がった時刻」だから。混ぜると、動画が上がっただけで
 * 静止画が置き換わったことになる。
 */

import { parseMotionRef } from "@p5stage/shared";
import { invalidateFiles } from "../http/read-cache";
import { env } from "cloudflare:workers";

import { orphanCutoff } from "../assets/gc-plan";
import { readGcState, writeGcState } from "../assets/store";

import { thumbnailPrefix } from "./thumbnail";
import {
  LIST_PAGE_LIMIT,
  planSketchThumbnailGc,
  SKETCH_LIMIT,
  type StoredObject,
  thumbnailGraceMillis,
} from "./thumbnail-gc-plan";

/** 続きの位置 (`gc_state`)。最後に見た作品の ID。 */
const CURSOR_KEY = "thumbnail_gc_cursor";

/** 先頭から。どの作品 ID よりも前に並ぶ値。 */
const CURSOR_START = "";

/** R2 の `list` と `delete` が 1 回に受ける上限。 */
const R2_BATCH = 1000;

/** 回収を見に行く作品。 */
export interface ThumbnailGcCandidate {
  /** 作品の ID。サムネイルの鍵の主体 (#445)。 */
  readonly id: string;
  /** 今の静止画の版。これは必ず残す。無ければ静止画は消さない。 */
  readonly thumbnailRevision: string | null;
  /** 今の動画の版 (ADR 0042)。これは必ず残す。無ければ動画は消さない。 */
  readonly motionRevision: string | null;
  /** 作品の顔の静止画・動画の版 (#679)。これも必ず残す。 */
  readonly publishedThumbnailRevision: string | null;
  readonly publishedMotionRevision: string | null;
}

/**
 * 見に行く作品を、ID の順に `after` の続きから引く。
 *
 * - **今の 1 枚がある作品だけ** (`thumbnail_revision` か `motion_thumbnail` が
 *   NULL でない)。残すべき 1 枚が分からない種別には手を出さない (`planThumbnailGc`)
 * - 削除した作品 (tombstone) は除く。あちらは `purge.ts` が Gist ごと消す。凍結した作品
 *   (ADR 0026) は含める — 顔は凍結した時点の 1 枚で、それより古い版は同じく使われない
 * - **猶予より前の版を 2 つ以上持つ作品だけ**。消せる 1 枚があるなら、その 1 枚の版と
 *   それを置き換えた 1 枚の版の 2 つが、どちらも猶予より前に台帳へ載っている
 *   (サムネイルを置けるのは配信中の版だけで、版は台帳へ載ってから配信中になる — `publishRevision`)。
 *   1 度しか保存していない作品や新しい作品のために R2 を一覧しないための足切りで、
 *   外れても消し残すだけ (消しすぎる方には倒れない)
 */
export async function listThumbnailGcCandidates(
  db: D1Database,
  after: string,
  cutoff: number,
  limit: number
): Promise<ThumbnailGcCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.thumbnail_revision, s.motion_thumbnail,
              s.published_thumbnail_revision, s.published_motion_thumbnail
         FROM sketches s
        WHERE s.id > ?
          AND s.gist_id IS NOT NULL
          AND (s.thumbnail_revision IS NOT NULL OR s.motion_thumbnail IS NOT NULL)
          AND s.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM gist_revisions r
                       WHERE r.gist_id = s.gist_id AND r.created_at <= ?
                       LIMIT 1 OFFSET 1)
        ORDER BY s.id
        LIMIT ?`
    )
    .bind(after, cutoff, limit)
    .all<{
      readonly id: string;
      readonly thumbnail_revision: string | null;
      readonly motion_thumbnail: string | null;
      readonly published_thumbnail_revision: string | null;
      readonly published_motion_thumbnail: string | null;
    }>();

  return results.map((row) => ({
    id: row.id,
    thumbnailRevision: row.thumbnail_revision,
    // 読めない値は「無い」に倒す — 動画は消さない側へ倒れる。
    motionRevision: parseMotionRef(row.motion_thumbnail)?.revision ?? null,
    publishedThumbnailRevision: row.published_thumbnail_revision,
    publishedMotionRevision:
      parseMotionRef(row.published_motion_thumbnail)?.revision ?? null,
  }));
}

/**
 * その作品のサムネイル (静止画と動画) を R2 から一覧する (`LIST_PAGE_LIMIT` ページまで)。
 *
 * 種別の振り分けと、読めない形のキーを飛ばすのは計画の側 (`planSketchThumbnailGc`)。
 */
async function listStoredObjects(
  bucket: R2Bucket,
  sketchId: string
): Promise<StoredObject[]> {
  const stored: StoredObject[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < LIST_PAGE_LIMIT; page += 1) {
    const listed = await bucket.list({
      prefix: thumbnailPrefix(sketchId),
      limit: R2_BATCH,
      ...(cursor === undefined ? {} : { cursor }),
    });

    for (const object of listed.objects) {
      stored.push({ key: object.key, uploadedAt: object.uploaded.getTime() });
    }

    if (!listed.truncated) break;
    cursor = listed.cursor;
  }

  return stored;
}

/** 1 作品分を回収する。消した数と、猶予の内で待っている数を返す。失敗したら投げる。 */
async function collectSketchThumbnails(
  bucket: R2Bucket,
  candidate: ThumbnailGcCandidate,
  cutoff: number
): Promise<{ readonly deleted: number; readonly waiting: number }> {
  const stored = await listStoredObjects(bucket, candidate.id);
  const plan = planSketchThumbnailGc(
    { ...candidate, sketchId: candidate.id },
    stored,
    cutoff
  );

  for (let index = 0; index < plan.keys.length; index += R2_BATCH) {
    await bucket.delete(plan.keys.slice(index, index + R2_BATCH));
  }

  return { deleted: plan.keys.length, waiting: plan.waiting };
}

export interface ThumbnailGcReport {
  /** 見に行った作品の数。 */
  readonly scanned: number;
  /** 消したサムネイルの数。 */
  readonly deleted: number;
  /** 置き換わったが、まだ猶予の内にあるサムネイルの数。消さずに数えるだけ。 */
  readonly waiting: number;
  /** 一覧か削除に失敗した作品の数。次の周回がやり直す。 */
  readonly failed: number;
  /** 最後の作品まで見終えたか。見終えたら次の起動は先頭から。 */
  readonly wrapped: boolean;
}

/** 回収を 1 回分走らせる (Cron)。 */
export async function runThumbnailGc(now: number): Promise<ThumbnailGcReport> {
  // 設定は E2E 専用で `wrangler.jsonc` に無い (= `wrangler types` の生成物に現れない)
  // ので、型を通さずに読む (`session/context.ts` の `GITHUB_TEST_ORIGIN` と同じ)。
  const values = env as unknown as Record<string, string | undefined>;
  const cutoff = orphanCutoff(
    now,
    thumbnailGraceMillis(values.THUMBNAIL_GC_GRACE_HOURS)
  );

  const after = (await readGcState(env.DB, CURSOR_KEY)) ?? CURSOR_START;
  const candidates = await listThumbnailGcCandidates(
    env.DB,
    after,
    cutoff,
    SKETCH_LIMIT
  );

  let deleted = 0;
  let waiting = 0;
  let failed = 0;
  const collectedSketches: string[] = [];
  for (const candidate of candidates) {
    try {
      const result = await collectSketchThumbnails(
        env.CONTENT,
        candidate,
        cutoff
      );
      deleted += result.deleted;
      waiting += result.waiting;
      if (result.deleted > 0) collectedSketches.push(candidate.id);
    } catch {
      // 1 件の失敗で残りを止めない。位置は進めるが、周回が戻ってきたときにやり直す。
      failed += 1;
    }
  }

  if (deleted > 0) await invalidateFiles();
  // 上限まで引けたなら続きがある。引けなかったなら最後まで見たので、先頭へ戻す。
  const last = candidates[candidates.length - 1];
  const next =
    last === undefined || candidates.length < SKETCH_LIMIT
      ? CURSOR_START
      : last.id;
  const wrapped = next === CURSOR_START;
  await writeGcState(env.DB, CURSOR_KEY, next, now);

  const report = {
    scanned: candidates.length,
    deleted,
    waiting,
    failed,
    wrapped,
  };
  // 消したものは戻せないので、何をどれだけ消したかを必ず残す (ADR 0015 と同じ)。
  // 対象の作品 ID も出す。「共有したカードのサムネイルが消えた」と言われたときの手掛かり。
  console.log(
    `thumbnail-gc ${JSON.stringify({ ...report, sketches: collectedSketches })}`
  );
  return report;
}
