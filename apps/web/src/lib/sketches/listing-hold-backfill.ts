/**
 * 一覧に載せない理由 (`listing_hold`) の埋め戻し (#552 / ADR 0084)。
 *
 * 判定は版が進むとき (`setCurrentRevision`) にだけ書かれるので、#450 より前の作品は
 * NULL (載せてよい) のまま残る。雛形のまま公開した作品・派生しただけの作品が、次に
 * 保存されるまで一覧を埋め続ける。ここで既存の作品を 1 件ずつ判定し直す。
 *
 * - **雛形かどうか**は、配信している今の版のコピー (R2) から求める。GitHub には行かない
 * - **派生した時点から変えていないか**は、派生した時点の親の版のコピー (R2 の
 *   `forked_from_revision`) の指紋と比べる。派生は親の Gist をそのまま写して子の最初の版を
 *   作る (`api/sketches/[id]/fork.ts` — `LICENSE` とタイトルファイルは読み出しで外れる) ので、
 *   親のその版の中身は子の最初の版の中身と同じ。コピーが無ければ派生の判定はしない
 *   (雛形の判定だけ書く)
 *
 * 1 回の起動で `BACKFILL_LIMIT` 件だけ進め、位置を `gc_state` に持ち越す。最後まで
 * 進んだら「済み」を書き、以後は状態を 1 つ読むだけで返る。
 */

import { env } from "cloudflare:workers";

import { readGcState, writeGcState } from "../assets/store";

import { contentFingerprint, contentVerdict } from "./fingerprint";
import { getRevision } from "./revision-store";
import {
  backfillListingHold,
  countListing,
  listListingHoldBackfillTargets,
  type ListingHoldBackfillTarget,
} from "./store";

/** 続きの位置 (`gc_state`)。最後に見た作品の ID。 */
const BACKFILL_KEY = "listing_hold_backfill_cursor";

/** 見終えた目印。作品の ID (16 文字) にならない値にする。 */
const BACKFILL_DONE = "done";

/**
 * 1 回の起動で判定し直す作品の数。
 *
 * 1 件に R2 の読み出しが 1〜2 回と D1 の書き込みが 1 回。同じ Cron の中で R2 を走査する
 * 回収も走るので、持ち時間を使い切らない大きさにしておく。
 */
const BACKFILL_LIMIT = 100;

export interface ListingHoldBackfillReport {
  /** 引いた作品の数。終わっていれば 0。 */
  readonly scanned: number;
  /** 判定を書き直せた数。 */
  readonly judged: number;
  /** 書き直した結果、雛形のまま (`template`) だった数。 */
  readonly template: number;
  /** 書き直した結果、派生した時点から変えていない (`unchanged_fork`) だった数。 */
  readonly unchangedFork: number;
  /** 今の版のコピーが読めず、判定しなかった数。 */
  readonly missing: number;
  /** 見終えたか。 */
  readonly done: boolean;
}

/** 派生した時点の親の版の指紋。派生でない・コピーが読めなければ null。 */
async function forkPointDigest(
  target: ListingHoldBackfillTarget
): Promise<string | null> {
  if (target.forkedFromDigest !== null) return target.forkedFromDigest;
  if (target.parentGistId === null || target.forkedFromRevision === null) {
    return null;
  }
  const files = await getRevision(
    { db: env.DB, bucket: env.CONTENT },
    target.parentGistId,
    target.forkedFromRevision
  );
  return files === null ? null : contentFingerprint(files);
}

/** 続きから 1 バッチ分だけ進める。 */
export async function runListingHoldBackfill(
  now: number
): Promise<ListingHoldBackfillReport> {
  const cursor = await readGcState(env.DB, BACKFILL_KEY);
  if (cursor === BACKFILL_DONE) {
    return {
      scanned: 0,
      judged: 0,
      template: 0,
      unchangedFork: 0,
      missing: 0,
      done: true,
    };
  }

  // 流す前の数を残す (最初の起動だけ)。見終えたときの数と比べれば、埋め戻しで一覧から
  // 外れた作品の数が分かる (#552 の確認方法)。
  if (cursor === null) {
    console.log(
      `listing-hold-backfill before ${JSON.stringify(await countListing(env.DB))}`
    );
  }

  const targets = await listListingHoldBackfillTargets(
    env.DB,
    cursor,
    BACKFILL_LIMIT
  );

  let judged = 0;
  let template = 0;
  let unchangedFork = 0;
  let missing = 0;
  for (const target of targets) {
    const files = await getRevision(
      { db: env.DB, bucket: env.CONTENT },
      target.gistId,
      target.currentRevision
    );
    // 今の版のコピーが無い作品は、次に閲覧されたとき (埋め合わせ) か保存されたときに
    // `publishRevision` が判定する。ここで GitHub へ取りに行かない。
    if (files === null) {
      missing += 1;
      continue;
    }

    const verdict = await contentVerdict(files);
    const forkDigest = await forkPointDigest(target);
    const written = await backfillListingHold(
      env.DB,
      target.id,
      target.currentRevision,
      verdict,
      forkDigest
    );
    if (!written) continue;
    judged += 1;
    if (verdict.template) template += 1;
    else if (forkDigest !== null && forkDigest === verdict.fingerprint) {
      unchangedFork += 1;
    }
  }

  const last = targets.at(-1);
  const done = targets.length < BACKFILL_LIMIT || last === undefined;
  await writeGcState(env.DB, BACKFILL_KEY, done ? BACKFILL_DONE : last.id, now);

  const report = {
    scanned: targets.length,
    judged,
    template,
    unchangedFork,
    missing,
    done,
  };
  // 回収と同じく結果を残す。
  console.log(`listing-hold-backfill ${JSON.stringify(report)}`);
  if (done) {
    console.log(
      `listing-hold-backfill after ${JSON.stringify(await countListing(env.DB))}`
    );
  }
  return report;
}
