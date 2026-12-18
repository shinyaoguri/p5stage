/**
 * 編集の回ごとの静止画 (#447 の段 2 / #1040 / ADR 0156 決定 5) の決まり。
 *
 * タイムラプスの素材。作者のエディタが保存の着地で撮った静止画を受け取り、編集の回ごとに
 * 上限まで間引いて残す。作品の顔のサムネイル (ADR 0134) とも作業中だけの画像 (ADR 0144) とも
 * 別物で、置き場 (`stills/`)・表 (`sketch_stills`)・受け口を共有しない。
 *
 * ここには D1 にも R2 にも触らない純ロジックだけを置く (置き場の読み書きは `stills-store.ts`)。
 *
 * - **回とは時刻の境で結ぶ。** 静止画は撮った版が台帳に載った時刻 (`revisionAt`) を持ち、回の
 *   境 (`sketch_edit_sessions.sealed_through`) と同じ物差しで比べる。撮った時点では回の行が
 *   まだ無いので、回の番号は持たない
 * - **回ごとに {@link MAX_STILLS_PER_SESSION} 枚まで。** 超えたら、回の最初と最後を残して
 *   間隔が均等に近づくよう間引く ({@link planStillThinning})
 * - R2 の前置きはサムネイル (`thumbs/`) の外に置く。古いサムネイルの回収 (ADR 0036・0134 の
 *   予定表) は `thumbs/<sketchId>/` しか見ないので、静止画には触れない
 */

import type { Sketch } from "./sketch";

/** 形式は JPEG 1 つ。作業中だけの画像 (`LIVE_FRAME_MIME`) と同じ理由 (小さく、どの canvas も書ける)。 */
export const STILL_MIME = "image/jpeg";

/**
 * 受け取る上限 (バイト)。登録サムネイル (`MAX_THUMBNAIL_BYTES`) と揃える。送り手のブラウザを
 * 信用しないための歯止めで、ふつうの静止画はこれに届かない。
 */
export const MAX_STILL_BYTES = 512 * 1024;

/**
 * 1 回の編集に残す枚数の上限 (#447 の 2026-12-16 の決定の目安)。実行のたびに版が作られる
 * (ADR 0109 決定 1・#908) ので、版の数で素材を膨らませない。
 */
export const MAX_STILLS_PER_SESSION = 12;

/**
 * 縮小後の長辺 (px)。作業中だけの画像 (480px — タイルに出すだけ) より大きくする: タイムラプスは
 * 作品ページの実行面の大きさで再生しうる。JPEG なのでふつうは数十 KB に収まり、1 回 12 枚でも
 * 1 MB に届かない。再生の画面 (段 3) で足りなければ、それ以後に撮る分から変える。
 */
export const STILL_EDGE = 640;

/** JPEG の画質 (`canvas.toBlob` の値)。 */
export const STILL_QUALITY = 0.75;

/**
 * 撮る間隔の下限 (ミリ秒)。保存が続いても、これより細かくは撮らない (最後の保存は必ず撮る)。
 *
 * 1 回 12 枚まで間引くので、6 分書けば上限に届き、それより長い回は間引きで間隔が均される。
 * 1 時間の回で送るのは 120 枚まで (受け取りごとに R2 へ 1 回書き、D1 は 1 行足して 1 行消す)。
 * 作業中だけの画像 (15 秒) より粗いのは、こちらが残り続けるもので、絵の育ち方を追うには
 * 分単位で足りるため。
 */
export const STILL_CAPTURE_INTERVAL_MS = 30_000;

/** キーの前置き。リビジョンのコピー (`gists/`)・サムネイル (`thumbs/`)・作業中の画像と混ざらないよう分ける。 */
export const STILL_KEY_PREFIX = "stills/";

/** 置いてある静止画 1 枚。表の行と R2 のキーはこの組で決まる。 */
export interface StillRef {
  /** 撮った版が台帳 (`gist_revisions`) に載った時刻 (エポックミリ秒)。時計ではない。 */
  readonly revisionAt: number;
  /** 撮った版。 */
  readonly revision: string;
}

/** 作品の静止画の前置き。作品を消すときは前置きごと消す (`purge.ts`)。 */
export function stillPrefix(sketchId: string): string {
  return `${STILL_KEY_PREFIX}${sketchId}/`;
}

/**
 * 静止画のキー。表の行 (主キー) と 1 対 1 に決まる — 同じ版を撮り直したら上書きし、間引いた
 * 行の画像を探さずに消せる。
 */
export function stillKey(sketchId: string, still: StillRef): string {
  return `${stillPrefix(sketchId)}${String(still.revisionAt)}-${still.revision}.jpg`;
}

/** 受け口の URL。 */
export function stillsPath(sketchId: string): string {
  return `/api/sketches/${encodeURIComponent(sketchId)}/stills`;
}

/** 並べる順 (台帳の時刻、同じ時刻は版の文字列)。表の主キーの順と同じ。 */
export function compareStills(a: StillRef, b: StillRef): number {
  if (a.revisionAt !== b.revisionAt) return a.revisionAt - b.revisionAt;
  if (a.revision === b.revision) return 0;
  return a.revision < b.revision ? -1 : 1;
}

/**
 * 1 回の静止画から、上限に収めるために消すものを選ぶ。
 *
 * - **回の最初と最後は残す。** 最後は回の終わりの姿 (ADR 0156 決定 5 — 作者のブラウザが閉じる
 *   瞬間には撮れないので、最後に撮れた 1 枚を回の終わりとみなす)。最初は絵が育ち始める所
 * - 間の 1 枚ずつについて、それを消したときにできる隙間 (両隣の時刻の差) を比べ、**最も狭い
 *   ものから**消す。同じ幅なら古い方。詰まった所から抜けるので、残りの間隔は均等に近づく
 * - 1 枚足すごとに呼べば、消すのは高々 1 枚 (それまでに上限へ収めてあるので)
 *
 * 上限が 2 未満なら最初と最後を残せないので、何も消さない (呼ぶ側の定数の誤り)。
 */
export function planStillThinning(
  stills: readonly StillRef[],
  max: number = MAX_STILLS_PER_SESSION
): StillRef[] {
  if (max < 2) return [];
  const kept = [...stills].sort(compareStills);
  const dropped: StillRef[] = [];
  while (kept.length > max) {
    let index = 1;
    let narrowest = Number.POSITIVE_INFINITY;
    for (let i = 1; i < kept.length - 1; i += 1) {
      const gap =
        (kept[i + 1]?.revisionAt ?? 0) - (kept[i - 1]?.revisionAt ?? 0);
      if (gap < narrowest) {
        narrowest = gap;
        index = i;
      }
    }
    const [removed] = kept.splice(index, 1);
    if (removed !== undefined) dropped.push(removed);
  }
  return dropped;
}

/** 受け取りを断る理由 (`jsonError` に渡す)。 */
export interface StillRejection {
  readonly status: 404 | 409;
  readonly code: "not_found" | "stale_revision";
  readonly message: string;
}

/**
 * 送られてきた静止画を置いてよいか。置いてよければ、その版を返す。
 *
 * 1. **作者だけ。** 他人の作品は「見つからない」と答える (存在を漏らさない)
 * 2. **今の版を撮ったものだけ。** 古い版の画像を後から差し込ませない (作業中だけの画像の
 *    `planLiveFrameUpload` と同じ)。版の台帳の時刻は呼ぶ側が引き、無ければやはり断る
 */
export function planStillUpload(
  sketch: Pick<Sketch, "ownerId" | "currentRevision" | "gistId">,
  userId: number,
  revision: string | null
): string | StillRejection {
  if (sketch.ownerId !== userId) {
    return { status: 404, code: "not_found", message: "作品が見つかりません" };
  }
  if (
    revision === null ||
    sketch.gistId === null ||
    revision !== sketch.currentRevision
  ) {
    return STALE_STILL;
  }
  return revision;
}

/** 今の版の静止画ではない (`planStillUpload` と、台帳に版が無かったとき)。 */
export const STALE_STILL: StillRejection = {
  status: 409,
  code: "stale_revision",
  message: "作品の今の版を撮った画像ではありません",
};

export function isStillRejection(
  plan: string | StillRejection
): plan is StillRejection {
  return typeof plan !== "string";
}
