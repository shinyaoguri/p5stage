/**
 * 古い版のサムネイルの回収の匙加減 (#189 / ADR 0036)。
 *
 * D1 も R2 も触らない純ロジックだけを置く (`assets/gc-plan.ts` と同じ切り方)。回収の
 * 本体 (`thumbnail-gc.ts`) は Cron からしか走らず、境界を実地で試すには**保存して
 * 30 日待つ**しかないので、「どのサムネイルを残し、どれをいつ消すか」をここに出して
 * 単体テストで固定する。
 */

import { graceMillis } from "../assets/gc-plan";

import { parseMotionKey, parseThumbnailKey, thumbnailKey } from "./thumbnail";

/**
 * 猶予 (30 日)。**日数を持つのはここ 1 か所。**
 *
 * SNS に共有済みのカードは、共有した時点の画像 URL を指し続ける。X や Facebook は画像を
 * 自前で写し取ることが多いので実害は小さい見込みだが、30 日分を残す費用も小さい
 * (Issue #189 の決定)。孤児 blob の猶予 (7 日 — `ASSET_GC_GRACE_HOURS`) とは理由が
 * 違うので、設定を共有しない。
 */
export const THUMBNAIL_GC_GRACE_DAYS = 30;

/**
 * 1 回の起動で見る作品の数。
 *
 * 1 件ごとに R2 の一覧が 1 回、消すものがあれば削除が 1 回要る。同じ Cron の中で
 * ほかの回収とバックフィルも走るので、孤児の Gist の回収 (20 件 × 5 リクエスト) と同じ
 * くらいのリクエスト数に収める。見切れなかった分は次の起動が続きから処理する。
 */
export const SKETCH_LIMIT = 50;

/**
 * 1 作品につき一覧をめくるページ数 (1 ページ 1000 枚)。
 *
 * 再実行のたびに保存される (debounce 1.5 秒) ので、1 作品が千枚を超えることはある。
 * めくり切らずに打ち切ってよいのは、**一覧が欠けても消しすぎない**ため — 欠けた一覧の
 * 中で見つかる「置き換えた 1 枚」は本当の置き換えより後に上がったものなので、判定は
 * 遅れる方にしか倒れない (`planThumbnailGc`)。残りは次の周回が処理する。
 */
export const LIST_PAGE_LIMIT = 2;

/**
 * 設定値 (時間) をミリ秒に直す。読めなければ 30 日。
 *
 * 設定 (`THUMBNAIL_GC_GRACE_HOURS`) は **E2E が猶予を縮めるためだけ**にあり、本番の
 * `wrangler.jsonc` には置かない。読み方 (書き損じを短い方へ倒さない) は孤児 blob の
 * 回収と同じものを使う。
 */
export function thumbnailGraceMillis(hours: string | undefined): number {
  return graceMillis(hours, THUMBNAIL_GC_GRACE_DAYS * 24);
}

/** R2 にある 1 枚。 */
export interface StoredThumbnail {
  readonly revision: string;
  /** R2 に上がった時刻 (ミリ秒)。 */
  readonly uploadedAt: number;
}

export interface ThumbnailGcPlan {
  /** 消す版。置き換わってから猶予を過ぎた。 */
  readonly due: readonly string[];
  /** 置き換わったが、まだ猶予の内にある数。消さずに数えるだけ。 */
  readonly waiting: number;
}

/**
 * 1 作品のサムネイルのうち、どれを消すか。
 *
 * 「マーク」を別に持たない。古い版が**置き換わった時刻は、次の 1 枚が R2 に上がった
 * 時刻**として既に残っている (アセットの回収がマークを要したのは、孤児になった時刻が
 * どこにも無かったため — ADR 0015)。上がった順に並べ、各版の猶予を「自分の次に
 * 上がった 1 枚の時刻」から数える。
 *
 * 残すものは 3 つ。
 *
 * 1. **今の 1 枚** (`currentRevision` — `sketches.thumbnail_revision`)。時刻を見ずに
 *    必ず残す。撮れないスケッチでは `current_revision` より古い版を指したままになるが、
 *    それが作品の顔であることに変わりはない
 * 2. **置き換える 1 枚がまだ無い版** (いちばん最後に上がった 1 枚)。今の 1 枚でないなら、
 *    それは保存と競合している最中の 1 枚 (R2 へ書いた後、D1 が進む前) でありうる
 * 3. 置き換わってから猶予を過ぎていない版
 *
 * 4. **作品の顔の 1 枚** (`keep` — `sketches.published_thumbnail_revision`。#679 /
 *    ADR 0108)。編集の回の途中は、作者以外に見せる 1 枚が今の 1 枚より古い。時刻を
 *    見ずに残す
 *
 * `currentRevision` が null (今の 1 枚が無い) なら何も消さない。残すべき 1 枚が
 * 分からない作品には手を出さない。
 *
 * @param cutoff これ以前に置き換わった版が対象 (`orphanCutoff`)。境界は含む
 * @param keep 今の 1 枚のほかに必ず残す版
 */
export function planThumbnailGc(
  currentRevision: string | null,
  stored: readonly StoredThumbnail[],
  cutoff: number,
  keep: readonly (string | null)[] = []
): ThumbnailGcPlan {
  if (currentRevision === null) return { due: [], waiting: 0 };

  // R2 の一覧はキー (SHA) の順で、時刻の順ではない。同じ時刻は版の名前で並びを決める
  // (どちらが先でも結果が実行ごとに変わらないようにするだけ)。
  const ordered = [...stored].sort(
    (a, b) => a.uploadedAt - b.uploadedAt || (a.revision < b.revision ? -1 : 1)
  );

  const due: string[] = [];
  let waiting = 0;
  ordered.forEach((thumbnail, index) => {
    if (thumbnail.revision === currentRevision) return;
    if (keep.includes(thumbnail.revision)) return;

    const successor = ordered[index + 1];
    if (successor === undefined) return;

    if (successor.uploadedAt <= cutoff) due.push(thumbnail.revision);
    else waiting += 1;
  });

  return { due, waiting };
}

/** R2 にある 1 つのオブジェクト (前置き `thumbs/<sketchId>/` で一覧したもの)。 */
export interface StoredObject {
  readonly key: string;
  /** R2 に上がった時刻 (ミリ秒)。 */
  readonly uploadedAt: number;
}

/** 1 作品の今の 1 枚 (種別ごと)。どちらも無ければ null。 */
export interface CurrentThumbnails {
  /** 作品の ID。サムネイルの鍵の主体 (#445)。 */
  readonly sketchId: string;
  /** 今の静止画の版 (`sketches.thumbnail_revision`)。 */
  readonly thumbnailRevision: string | null;
  /** 今の動画の版 (`sketches.motion_thumbnail` — ADR 0042)。 */
  readonly motionRevision: string | null;
  /**
   * 作品の顔の静止画・動画の版 (`published_*` — #679 / ADR 0108)。今の 1 枚と同じく
   * 必ず残す。編集の回の途中は今の 1 枚より古い。
   */
  readonly publishedThumbnailRevision: string | null;
  readonly publishedMotionRevision: string | null;
}

/**
 * 1 作品のサムネイル (静止画と動画) のうち、どれを消すか。消すキーを返す。
 *
 * **静止画と動画は別々に {@link planThumbnailGc} にかける** (#268 / ADR 0042)。
 * 今の 1 枚が種別ごとに違ううえ、置き換わった時刻は「同じ種別の次の 1 枚が上がった
 * 時刻」だから。混ぜると、動画が上がっただけで静止画が置き換わったことになり、
 * 撮れない版が続く作品の静止画 (今の 1 枚より新しい) を消しかねない。
 *
 * 読めない形のキー・別の作品のキーは数えない。何か分からないものは消さない。
 */
export function planSketchThumbnailGc(
  current: CurrentThumbnails,
  stored: readonly StoredObject[],
  cutoff: number
): { readonly keys: readonly string[]; readonly waiting: number } {
  const stills: StoredThumbnail[] = [];
  const motions: StoredThumbnail[] = [];
  // 動画の版 → キー。形式 (拡張子) は版ごとに違いうるので、キーは一覧から取る。
  const motionKeys = new Map<string, string[]>();

  for (const { key, uploadedAt } of stored) {
    const still = parseThumbnailKey(key);
    if (still !== null) {
      if (still.sketchId === current.sketchId) {
        stills.push({ revision: still.revision, uploadedAt });
      }
      continue;
    }
    const motion = parseMotionKey(key);
    if (motion === null || motion.sketchId !== current.sketchId) continue;
    const { revision } = motion.ref;
    motions.push({ revision, uploadedAt });
    motionKeys.set(revision, [...(motionKeys.get(revision) ?? []), key]);
  }

  const stillPlan = planThumbnailGc(current.thumbnailRevision, stills, cutoff, [
    current.publishedThumbnailRevision,
  ]);
  const motionPlan = planThumbnailGc(current.motionRevision, motions, cutoff, [
    current.publishedMotionRevision,
  ]);
  return {
    keys: [
      ...stillPlan.due.map((revision) =>
        thumbnailKey(current.sketchId, revision)
      ),
      ...motionPlan.due.flatMap((revision) => motionKeys.get(revision) ?? []),
    ],
    waiting: stillPlan.waiting + motionPlan.waiting,
  };
}
