/**
 * 古い版のサムネイルの回収の匙加減 (#189 / ADR 0036)。
 *
 * D1 も R2 も触らない純ロジックだけを置く (`assets/gc-plan.ts` と同じ切り方)。回収の
 * 本体 (`thumbnail-gc.ts`) は Cron からしか走らず、境界を実地で試すには**保存して
 * 30 日待つ**しかないので、「どの絵を残し、どれをいつ消すか」をここに出して単体テストで
 * 固定する。
 */

import { graceMillis } from "../assets/gc-plan";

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
 * ほかの回収とバックフィルも走るので、孤児の Gist の回収 (20 件 × 5 往復) と同じ
 * くらいの往復数に収める。見切れなかった分は次の起動が続きから拾う。
 */
export const SKETCH_LIMIT = 50;

/**
 * 1 作品につき一覧をめくるページ数 (1 ページ 1000 枚)。
 *
 * 再実行のたびに保存される (debounce 1.5 秒) ので、1 作品が千枚を超えることはある。
 * めくり切らずに打ち切ってよいのは、**一覧が欠けても消しすぎない**ため — 欠けた一覧の
 * 中で見つかる「置き換えた絵」は本当の置き換えより後に上がった絵なので、判定は遅れる
 * 方にしか倒れない (`planThumbnailGc`)。残りは次の周回が拾う。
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
 * 「印」を別に持たない。古い版が**置き換わった時刻は、次の絵が R2 に上がった時刻**
 * として既に残っている (アセットの回収が印を要したのは、孤児になった時刻がどこにも
 * 無かったため — ADR 0015)。上がった順に並べ、各版の猶予を「自分の次に上がった絵の
 * 時刻」から数える。
 *
 * 残すものは 3 つ。
 *
 * 1. **今の 1 枚** (`currentRevision` — `sketches.thumbnail_revision`)。時刻を見ずに
 *    必ず残す。撮れないスケッチでは `current_revision` より古い版を指したままになるが、
 *    それが作品の顔であることに変わりはない
 * 2. **置き換えた絵がまだ無い版** (いちばん最後に上がった絵)。今の 1 枚でないなら、
 *    それは保存と競合している最中の絵 (R2 へ書いた後、D1 が進む前) でありうる
 * 3. 置き換わってから猶予を過ぎていない版
 *
 * `currentRevision` が null (今の 1 枚が無い) なら何も消さない。残すべき 1 枚が
 * 分からない作品には手を出さない。
 *
 * @param cutoff これ以前に置き換わった版が対象 (`orphanCutoff`)。境界は含む
 */
export function planThumbnailGc(
  currentRevision: string | null,
  stored: readonly StoredThumbnail[],
  cutoff: number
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

    const successor = ordered[index + 1];
    if (successor === undefined) return;

    if (successor.uploadedAt <= cutoff) due.push(thumbnail.revision);
    else waiting += 1;
  });

  return { due, waiting };
}
