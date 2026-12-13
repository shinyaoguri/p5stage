/**
 * 生きている作品の、古い版のサムネイルを回収する (#189 / ADR 0036、#800 / ADR 0134)。
 *
 * サムネイルは保存のたびに `thumbs/<sketchId>/<revision>.png` として 1 枚ずつ増える
 * (ADR 0019)。作品が指すのは `sketches.thumbnail_revision` の 1 枚だけで、それより
 * 古い版はどこからも使われない。作品ごと消える場合 (`purge.ts`) のほかに消す道が
 * 無かった分を、ここが受け持つ。
 *
 * 走るのは Cron からだけ (`worker.ts`)。
 *
 * **見に行くのは、置き換えの印 (`sketches.thumbnail_superseded_at`) が猶予を過ぎた作品
 * だけ** (ADR 0134)。印は「まだ回収していない置き換えのうち、いちばん早いものの時刻」で、
 * サムネイルを記す文 (`setThumbnailRevision` / `setMotionThumbnail`) と区切り
 * (`sealAssignments`) が同じ文の中で付ける。保存の経路に足すクエリは無い。作品を ID の順に
 * 一巡していた頃 (ADR 0036) は、回収を済ませた作品も毎回一覧していた (空振り)。
 *
 * 1 回の起動の流れ。
 *
 * 1. 印が猶予を過ぎた作品を、印の古い順に `SKETCH_LIMIT` 件引く
 * 2. 作品ごとに R2 の `thumbs/<sketchId>/` を一覧し、消す版を決める (`planSketchThumbnailGc`)。
 *    一覧の回数が 1 起動の予算 (`LIST_BUDGET`) を割りそうなら、そこで止める
 * 3. 消して、次の印 (猶予の内に残った版のいちばん早い置き換えの時刻か、無ければ NULL) を書く
 *
 * **消すかどうかは今までどおり R2 の時刻だけで決める。** 印は見に行く時期を決めるだけで、
 * 早く倒れても空振りが 1 回増えるだけ。遅れても消すのが遅れるだけで、消しすぎない。
 *
 * 台帳を持たないので、アセットの回収にある「R2 → D1 の順」の心配が無い。途中で切れても、
 * 印は書き戻す前のまま (猶予を過ぎたまま) なので、次の起動が同じ作品をやり直すだけ
 * (R2 の削除は何度やっても同じ結果)。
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

import { thumbnailPrefix } from "./thumbnail";
import {
  LIST_BUDGET,
  LIST_PAGE_LIMIT,
  nextThumbnailMark,
  planSketchThumbnailGc,
  SKETCH_LIMIT,
  type StoredObject,
  thumbnailGraceMillis,
} from "./thumbnail-gc-plan";

/** R2 の `list` と `delete` が 1 回に受ける上限。 */
const R2_BATCH = 1000;

/** 印の書き戻しを 1 つの batch にまとめる数。D1 は batch を 1 クエリと数える (ADR 0047)。 */
const WRITE_BATCH = 100;

/** 1 起動の上限。テストが小さくして境界を見る。 */
export interface ThumbnailGcLimits {
  /** 引く作品の数。 */
  readonly sketches: number;
  /** 1 作品につき一覧をめくるページ数。 */
  readonly pagesPerSketch: number;
  /** 1 起動で一覧する回数。 */
  readonly listBudget: number;
}

export const THUMBNAIL_GC_LIMITS: ThumbnailGcLimits = {
  sketches: SKETCH_LIMIT,
  pagesPerSketch: LIST_PAGE_LIMIT,
  listBudget: LIST_BUDGET,
};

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
  /** 引いたときの置き換えの印。 */
  readonly mark: number;
  /**
   * 引いたときの列の値そのもの。印を書き戻す文が「見ている間にサムネイルが
   * 動かなかったか」を確かめるのに使う。
   */
  readonly seen: readonly [
    number,
    string | null,
    string | null,
    string | null,
    string | null,
  ];
}

/**
 * 印が猶予を過ぎた作品を、印の古い順に引く。
 *
 * - 削除した作品 (tombstone) は除く。あちらは `purge.ts` が前置きごと消す (削除の文が
 *   印も消すので、ふつうは並ばない)。凍結した作品 (ADR 0026) は含める — 顔は凍結した
 *   時点の 1 枚で、それより古い版は同じく使われない
 * - 今の 1 枚が無い作品も引く。何も消さずに印を消して、並びから外す (`planThumbnailGc`)
 * - 同じ印の中は ID の順。並びが実行ごとに変わらないようにするだけ
 */
export async function listThumbnailGcCandidates(
  db: D1Database,
  cutoff: number,
  limit: number
): Promise<ThumbnailGcCandidate[]> {
  const { results } = await db
    .prepare(
      `SELECT id, thumbnail_superseded_at, thumbnail_revision, motion_thumbnail,
              published_thumbnail_revision, published_motion_thumbnail
         FROM sketches
        WHERE thumbnail_superseded_at <= ?
          AND deleted_at IS NULL
        ORDER BY thumbnail_superseded_at, id
        LIMIT ?`
    )
    .bind(cutoff, limit)
    .all<{
      readonly id: string;
      readonly thumbnail_superseded_at: number;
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
    mark: row.thumbnail_superseded_at,
    seen: [
      row.thumbnail_superseded_at,
      row.thumbnail_revision,
      row.motion_thumbnail,
      row.published_thumbnail_revision,
      row.published_motion_thumbnail,
    ],
  }));
}

/** 印が猶予を過ぎたまま残っている作品の数 (回収の滞留)。 */
async function countBacklog(db: D1Database, cutoff: number): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM sketches
        WHERE thumbnail_superseded_at <= ? AND deleted_at IS NULL`
    )
    .bind(cutoff)
    .first<{ readonly n: number }>();
  return row?.n ?? 0;
}

/**
 * 見終えた作品の印を書き戻す文。
 *
 * **引いた後にサムネイルの列か印が動いていたら書かない。** 見ている間にサムネイルが
 * 記されたなら、その置き換えはこの一覧に入っていないことがある。印 (猶予を過ぎた値) を
 * そのまま残せば、次の起動がもう一度見る。
 */
function markStatement(
  db: D1Database,
  candidate: ThumbnailGcCandidate,
  next: number | null
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE sketches SET thumbnail_superseded_at = ?
        WHERE id = ? AND thumbnail_superseded_at IS ?
          AND thumbnail_revision IS ? AND motion_thumbnail IS ?
          AND published_thumbnail_revision IS ?
          AND published_motion_thumbnail IS ?`
    )
    .bind(next, candidate.id, ...candidate.seen);
}

/**
 * その作品のサムネイル (静止画と動画) を R2 から一覧する (`pageLimit` ページまで)。
 *
 * 種別の振り分けと、読めない形のキーを飛ばすのは計画の側 (`planSketchThumbnailGc`)。
 */
async function listStoredObjects(
  bucket: R2Bucket,
  sketchId: string,
  pageLimit: number,
  usage: ListUsage
): Promise<{
  readonly stored: readonly (StoredObject & { readonly size: number })[];
  readonly complete: boolean;
}> {
  const stored: (StoredObject & { readonly size: number })[] = [];
  let cursor: string | undefined;

  for (let page = 1; page <= pageLimit; page += 1) {
    // 失敗した一覧も予算から引く (リクエストは出ている)。
    usage.lists += 1;
    const listed = await bucket.list({
      prefix: thumbnailPrefix(sketchId),
      limit: R2_BATCH,
      ...(cursor === undefined ? {} : { cursor }),
    });

    for (const object of listed.objects) {
      stored.push({
        key: object.key,
        uploadedAt: object.uploaded.getTime(),
        size: object.size,
      });
    }

    if (!listed.truncated) return { stored, complete: true };
    cursor = listed.cursor;
  }

  return { stored, complete: false };
}

/** 1 起動で R2 を一覧した回数 (`LIST_BUDGET` と比べる)。 */
interface ListUsage {
  lists: number;
}

/** 1 作品分を回収する。失敗したら投げる (印は書き戻さない)。 */
async function collectSketchThumbnails(
  bucket: R2Bucket,
  candidate: ThumbnailGcCandidate,
  cutoff: number,
  now: number,
  pageLimit: number,
  usage: ListUsage
): Promise<{
  readonly deleted: number;
  readonly deletedBytes: number;
  readonly waiting: number;
  readonly next: number | null;
}> {
  const { stored, complete } = await listStoredObjects(
    bucket,
    candidate.id,
    pageLimit,
    usage
  );
  const plan = planSketchThumbnailGc(
    { ...candidate, sketchId: candidate.id },
    stored,
    cutoff
  );

  for (let index = 0; index < plan.keys.length; index += R2_BATCH) {
    await bucket.delete(plan.keys.slice(index, index + R2_BATCH));
  }

  const due = new Set(plan.keys);
  const deletedBytes = stored
    .filter(({ key }) => due.has(key))
    .reduce((sum, { size }) => sum + size, 0);
  return {
    deleted: plan.keys.length,
    deletedBytes,
    waiting: plan.waiting,
    next: nextThumbnailMark(
      {
        previous: candidate.mark,
        complete,
        deleted: plan.keys.length,
        nextSupersededAt: plan.nextSupersededAt,
      },
      now
    ),
  };
}

export interface ThumbnailGcReport {
  /** 見に行った作品の数。 */
  readonly scanned: number;
  /** R2 を一覧した回数。 */
  readonly listed: number;
  /** 見に行ったが、何も消さなかった作品の数 (空振り)。失敗は含めない。 */
  readonly idle: number;
  /** 消したサムネイルの数。 */
  readonly deleted: number;
  /** 消したサムネイルのバイト数。 */
  readonly deletedBytes: number;
  /** 置き換わったが、まだ猶予の内にあるサムネイルの数。消さずに数えるだけ。 */
  readonly waiting: number;
  /** 一覧か削除に失敗した作品の数。印は残るので、次の起動がやり直す。 */
  readonly failed: number;
  /** 起動の終わりに、印が猶予を過ぎたまま残っている作品の数 (次の起動へ回る分)。 */
  readonly backlog: number;
}

/**
 * 回収を 1 回分走らせる。消した作品の ID も返す (ログの手掛かり)。
 *
 * D1 へのクエリは、候補 1 + 印の書き戻し (100 件ずつの batch) + 滞留の数 1。
 * 上限まで埋まっても 7 回 (ADR 0047)。
 */
export async function collectThumbnails(
  db: D1Database,
  bucket: R2Bucket,
  now: number,
  graceMs: number,
  limits: ThumbnailGcLimits = THUMBNAIL_GC_LIMITS
): Promise<ThumbnailGcReport & { readonly sketches: readonly string[] }> {
  const cutoff = orphanCutoff(now, graceMs);
  const candidates = await listThumbnailGcCandidates(
    db,
    cutoff,
    limits.sketches
  );

  const usage: ListUsage = { lists: 0 };
  let scanned = 0;
  let idle = 0;
  let deleted = 0;
  let deletedBytes = 0;
  let waiting = 0;
  let failed = 0;
  const collectedSketches: string[] = [];
  const marks: D1PreparedStatement[] = [];
  for (const candidate of candidates) {
    // 始めた作品は必ず上限までめくれるようにする。足りなければ次の起動へ回す
    // (印は猶予を過ぎたままなので、次の起動の先頭の方に並ぶ)。
    if (limits.listBudget - usage.lists < limits.pagesPerSketch) break;
    scanned += 1;
    try {
      const result = await collectSketchThumbnails(
        bucket,
        candidate,
        cutoff,
        now,
        limits.pagesPerSketch,
        usage
      );
      deleted += result.deleted;
      deletedBytes += result.deletedBytes;
      waiting += result.waiting;
      if (result.deleted > 0) collectedSketches.push(candidate.id);
      else idle += 1;
      marks.push(markStatement(db, candidate, result.next));
    } catch {
      // 1 件の失敗で残りを止めない。印を書き戻さないので、次の起動がやり直す。
      failed += 1;
    }
  }

  for (let index = 0; index < marks.length; index += WRITE_BATCH) {
    await db.batch(marks.slice(index, index + WRITE_BATCH));
  }

  return {
    scanned,
    listed: usage.lists,
    idle,
    deleted,
    deletedBytes,
    waiting,
    failed,
    backlog: await countBacklog(db, cutoff),
    sketches: collectedSketches,
  };
}

/** 回収を 1 回分走らせる (Cron)。 */
export async function runThumbnailGc(now: number): Promise<ThumbnailGcReport> {
  // 設定は E2E 専用で `wrangler.jsonc` に無い (= `wrangler types` の生成物に現れない)
  // ので、型を通さずに読む (`session/context.ts` の `GITHUB_TEST_ORIGIN` と同じ)。
  const values = env as unknown as Record<string, string | undefined>;
  const { sketches, ...report } = await collectThumbnails(
    env.DB,
    env.CONTENT,
    now,
    thumbnailGraceMillis(values.THUMBNAIL_GC_GRACE_HOURS)
  );

  if (report.deleted > 0) await invalidateFiles();
  // 消したものは戻せないので、何をどれだけ消したかを必ず残す (ADR 0015 と同じ)。
  // 対象の作品 ID も出す。「共有したカードのサムネイルが消えた」と言われたときの手掛かり。
  console.log(`thumbnail-gc ${JSON.stringify({ ...report, sketches })}`);
  return report;
}
