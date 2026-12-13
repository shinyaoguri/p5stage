/**
 * 古い版のサムネイルの回収の匙加減 (#189 / ADR 0036、見に行く順は #800 / ADR 0134)。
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
 * 1 回の起動で見る作品の数 (ADR 0134)。
 *
 * 見に行くのは**置き換えの印 (`thumbnail_superseded_at`) が猶予を過ぎた作品だけ**なので、
 * 1 件ごとにふつう一覧 1 回と、消すものがあれば削除 1 回で済む。印が付くのは置き換えの
 * あった作品だけで、1 日に回ってくるのは「30 日前に置き換えのあった作品」の数に近い。
 * 印を付け始めた直後は、それまでにサムネイルを持っていた作品がすべて印を持って並ぶ
 * (マイグレーション 0058) ので、その一巡もこの数で割った日数で済む大きさにしてある
 * (12,000 作品で 24 日)。
 */
export const SKETCH_LIMIT = 500;

/**
 * 1 作品につき一覧をめくるページ数の上限 (1 ページ 1000 枚)。
 *
 * 再実行のたびに保存される (debounce 1.5 秒) ので、1 作品が千枚を超えることはある。
 * 一覧はいったん全部を手元に持ってから判定するので、Worker のメモリ (128 MB) に収まる
 * 大きさで切る (5 万枚で数 MB)。
 *
 * めくり切らずに打ち切ってよいのは、**一覧が欠けても消しすぎない**ため — 欠けた一覧の
 * 中で見つかる「置き換えた 1 枚」は本当の置き換えより後に上がったものなので、判定は
 * 遅れる方にしか倒れない (`planThumbnailGc`)。打ち切った作品は印を残し、次の起動が
 * もう一度見る (`nextThumbnailMark`)。
 */
export const LIST_PAGE_LIMIT = 50;

/**
 * 1 回の起動で R2 を一覧する回数の上限 (ADR 0134 / ADR 0047)。
 *
 * 作品の一覧は途中で次の起動に持ち越さない。残りの回数が 1 作品の上限
 * (`LIST_PAGE_LIMIT`) を割ったら、その起動はそこで止める — 始めた作品は必ず上限まで
 * めくれる。削除は一覧で見えたキーを 1000 件ずつ消すので、回数は一覧の回数を超えない。
 * 合わせて R2 へのリクエストは 1 起動 2,000 回まで。
 */
export const LIST_BUDGET = 1000;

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
  /**
   * 猶予の内にある版のうち、いちばん早く置き換わった時刻 (ミリ秒)。無ければ null。
   * この時刻が猶予を過ぎた日に、次に消せるものが出てくる (ADR 0134 の置き換えの印)。
   */
  readonly nextSupersededAt: number | null;
}

/**
 * 1 作品のサムネイルのうち、どれを消すか。
 *
 * 消すかどうかは R2 の時刻だけで決める。古い版が**置き換わった時刻は、次の 1 枚が
 * R2 に上がった時刻**として既に残っている (アセットの回収がマークを要したのは、孤児に
 * なった時刻がどこにも無かったため — ADR 0015)。上がった順に並べ、各版の猶予を
 * 「自分の次に上がった 1 枚の時刻」から数える。D1 の置き換えの印
 * (`thumbnail_superseded_at` — ADR 0134) は**いつ見に来るか**を決めるだけで、ここには
 * 入ってこない。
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
  if (currentRevision === null) {
    return { due: [], waiting: 0, nextSupersededAt: null };
  }

  // R2 の一覧はキー (SHA) の順で、時刻の順ではない。同じ時刻は版の名前で並びを決める
  // (どちらが先でも結果が実行ごとに変わらないようにするだけ)。
  const ordered = [...stored].sort(
    (a, b) => a.uploadedAt - b.uploadedAt || (a.revision < b.revision ? -1 : 1)
  );

  const due: string[] = [];
  let waiting = 0;
  let nextSupersededAt: number | null = null;
  ordered.forEach((thumbnail, index) => {
    if (thumbnail.revision === currentRevision) return;
    if (keep.includes(thumbnail.revision)) return;

    const successor = ordered[index + 1];
    if (successor === undefined) return;

    if (successor.uploadedAt <= cutoff) {
      due.push(thumbnail.revision);
      return;
    }
    waiting += 1;
    // 上がった順に見ているので、最初に見つかった猶予の内の 1 枚がいちばん早い。
    nextSupersededAt ??= successor.uploadedAt;
  });

  return { due, waiting, nextSupersededAt };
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
): {
  readonly keys: readonly string[];
  readonly waiting: number;
  /** 静止画と動画を合わせて、いちばん早いもの ({@link ThumbnailGcPlan})。 */
  readonly nextSupersededAt: number | null;
} {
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
    nextSupersededAt: earliest(
      stillPlan.nextSupersededAt,
      motionPlan.nextSupersededAt
    ),
  };
}

function earliest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/** 1 作品を見終えた結果のうち、次の印を決めるのに要るもの。 */
export interface ScannedSketch {
  /** 見に来たときの印。猶予を過ぎている (だから見に来た)。 */
  readonly previous: number;
  /** 一覧をめくり切ったか (`LIST_PAGE_LIMIT` で打ち切っていないか)。 */
  readonly complete: boolean;
  /** 消した数。 */
  readonly deleted: number;
  /** 計画の {@link ThumbnailGcPlan.nextSupersededAt}。 */
  readonly nextSupersededAt: number | null;
}

/**
 * 見終えた作品に書き戻す、次の置き換えの印 (ADR 0134)。null は「待っているものが無い」。
 *
 * - **めくり切った**なら、猶予の内にある版のいちばん早い置き換えの時刻。その時刻が猶予を
 *   過ぎた日にまた見に来る。待っているものが無ければ null で、次に置き換えがあるまで
 *   見に来ない
 * - **打ち切った**なら、見えなかった残りに消せるものがありうる。消せたものがあれば印を
 *   そのまま残し (猶予を過ぎているので、次の起動がもう一度見る)、消した分だけ縮んだ一覧を
 *   めくり直す。何も消せなかったなら、見えた範囲の待ちの時刻か、それも無ければ今
 *   (猶予の後にもう一度見る)。毎日同じ作品が予算を使い切り続けないようにするため。
 *   **打ち切った作品の印を null にはしない** — 見えなかった分が置き去りになる
 *
 * 印を早めに倒しても、見に来たときに何も消せない一覧が 1 回増えるだけで、消しすぎる方には
 * 倒れない (消すかどうかは {@link planThumbnailGc} が R2 の時刻で決める)。
 */
export function nextThumbnailMark(
  scan: ScannedSketch,
  now: number
): number | null {
  if (scan.complete) return scan.nextSupersededAt;
  if (scan.deleted > 0) return scan.previous;
  return scan.nextSupersededAt ?? now;
}
