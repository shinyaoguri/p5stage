/**
 * サムネイルの置き場と、受け付けてよいかの判断 (Phase 4-4 / ADR 0019)。
 *
 * 実体は配信用の R2 (`CONTENT`)。**正本ではない** — 失っても作者が撮り直せる
 * ので、アセット (`BLOBS`) ではなくリビジョンのコピーと同じ寿命の側に置く。
 * キーが `(sketchId, 識別子)` で、識別子は版と撮影の印 (`<revision>~<印>` — ADR 0134。
 * 古い画像は `<revision>` だけ)。書いた画像は二度と変わらず、無効化が要らない
 * (`revision-store.ts` と同じ考え方 — ADR 0011)。
 *
 * 鍵の主体は**作品**で、Gist ではない。サムネイルは作品のページとカードのための
 * もので、配信・回収・削除のどれも Gist の ID を知らずに済むようにする — Gist は
 * 作者の記録の置き場で、閲覧者にその場所を渡さない (#445)。
 *
 * 消える道は 2 つ。作品ごと消える場合 (`purge.ts`) と、今の 1 枚に置き換わってから
 * 猶予を過ぎた古い 1 枚の回収 (差し替えの予定表 `thumbnail-retirements.ts` — ADR 0134。
 * 予定表より前に溜まった分は総当たりの `thumbnail-gc.ts` — ADR 0036)。**受け取りの経路では
 * 消さない。**
 */

import {
  baseMime,
  formatMotionRef,
  formatThumbnailId,
  isMotionMime,
  type MotionMime,
  type MotionRef,
  parseMotionRef,
  parseThumbnailId,
  parseThumbnailLayout,
  THUMBNAIL_MIME,
  type ThumbnailLayout,
} from "@p5stage/shared";

import type { Sketch } from "./sketch";

/** キーの前置き。リビジョンのコピー (`gists/`) と混ざらないよう分ける。 */
export const THUMBNAIL_KEY_PREFIX = "thumbs/";

/** 1 枚のキー。配信も保存もここだけを見る。`thumbnailId` は版と撮影の印 (ADR 0134)。 */
export function thumbnailKey(sketchId: string, thumbnailId: string): string {
  return `${THUMBNAIL_KEY_PREFIX}${sketchId}/${thumbnailId}.png`;
}

/** 作品のサムネイル (静止画と動画) がまとまっている前置き。回収と削除が一覧に使う。 */
export function thumbnailPrefix(sketchId: string): string {
  return `${THUMBNAIL_KEY_PREFIX}${sketchId}/`;
}

/**
 * キーから `(sketchId, 識別子)` を取り出す。形が違えば null (ADR 0036)。`revision` は
 * 識別子 (`<revision>~<印>` か、旧形式の `<revision>` — ADR 0134) で、名前は版だけを
 * 持っていた頃のもの。
 *
 * 古い版の回収は R2 の一覧からどの版のサムネイルがあるかを知るので、キーが唯一の
 * 手掛かりになる。`thumbnailKey` の逆で、ずれていないことは単体テストが
 * ラウンドトリップで確かめる
 * (`parseRevisionKey` と同じ作法)。**読めない形のキーは回収の対象にしない** —
 * 何か分からないものは消さない。
 */
export function parseThumbnailKey(
  key: string
): { readonly sketchId: string; readonly revision: string } | null {
  if (!key.startsWith(THUMBNAIL_KEY_PREFIX) || !key.endsWith(".png")) {
    return null;
  }

  const middle = key.slice(THUMBNAIL_KEY_PREFIX.length, -".png".length);
  const parts = middle.split("/");
  if (parts.length !== 2) return null;

  const [sketchId, revision] = parts;
  if (!sketchId || !revision) return null;
  if (parseThumbnailId(revision) === null) return null;

  return { sketchId, revision };
}

/**
 * 動くサムネイル (#268 / ADR 0042) のキー。静止画の兄弟で、拡張子だけが違う。
 *
 * 同じ前置き (`thumbs/<sketchId>/`) に置くので、作品ごと消す道 (`purge.ts` の前置き
 * 削除) はそのまま動画も消す。
 */
export function motionKey(sketchId: string, ref: MotionRef): string {
  return `${THUMBNAIL_KEY_PREFIX}${sketchId}/${formatMotionRef(ref)}`;
}

/**
 * キーから `(sketchId, 版と形式)` を取り出す。動画のキーでなければ null。
 *
 * `parseThumbnailKey` (静止画) とは互いに相手のキーを読まない — 回収はそれぞれの
 * 「今の 1 枚」で別々に判定するので、種別を取り違えると今の 1 枚を消しうる。
 */
export function parseMotionKey(
  key: string
): { readonly sketchId: string; readonly ref: MotionRef } | null {
  if (!key.startsWith(THUMBNAIL_KEY_PREFIX)) return null;
  const parts = key.slice(THUMBNAIL_KEY_PREFIX.length).split("/");
  if (parts.length !== 2) return null;
  const [sketchId, file] = parts;
  if (!sketchId || !file) return null;
  const ref = parseMotionRef(file);
  return ref === null ? null : { sketchId, ref };
}

/** 動画を書く。静止画と同じく、同じキーには同じ中身しか来ない。 */
export async function putMotion(
  bucket: R2Bucket,
  sketchId: string,
  ref: MotionRef,
  body: Uint8Array
): Promise<void> {
  await bucket.put(motionKey(sketchId, ref), body, {
    httpMetadata: { contentType: ref.mime },
  });
}

/**
 * 書く。識別子は受け取りのたびにサーバーが作る (撮影の印 — ADR 0134) ので、同じキーに
 * 別の中身は来ない。
 */
export async function putThumbnail(
  bucket: R2Bucket,
  sketchId: string,
  thumbnailId: string,
  body: Uint8Array
): Promise<void> {
  await bucket.put(thumbnailKey(sketchId, thumbnailId), body, {
    httpMetadata: { contentType: THUMBNAIL_MIME },
  });
}

/** 受け付けなかった理由。呼び出し側が HTTP の答えに変える。 */
export interface ThumbnailRejection {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/**
 * 送られてきた版が配信中の版ではない。
 *
 * 出どころは 2 つあり、送った側には同じ答えを返す — 受け取りの時点で既に進んでいた
 * (`planThumbnailUpload`) のと、確かめてから D1 に書くまでの間に進んだ
 * (`setThumbnailRevision` が書けなかった — #215) のと。
 */
export const STALE_REVISION: ThumbnailRejection = {
  status: 409,
  code: "stale_revision",
  message: "配信中の版と一致しません",
};

/** 受け付けたときの宛先。 */
export interface ThumbnailTarget {
  readonly sketchId: string;
  /** 撮った版 (配信中の版)。 */
  readonly revision: string;
  /** 置く 1 枚の識別子 (`<revision>~<撮影の印>` — ADR 0134)。 */
  readonly thumbnailId: string;
}

/**
 * その作品のその版に、この人がサムネイルを置けるか。
 *
 * D1 にも R2 にも触らない純ロジック (`fork.ts` と同じ切り方)。**版を指定させる**のは、
 * 保存と撮影の間に別のタブがもう一度保存していることがあるため — 指定が今の版と
 * 食い違うなら、それは画面に出ていたのとは違う作品のサムネイルになっている。
 *
 * 所有者しか置けない。作品ページ (閲覧者側) は撮らないので、他人の実行結果が
 * 作者の作品の顔になる経路は存在しない。
 *
 * **識別子はサーバーが作る** (`mark` は受け取りのたびに `thumbnailMark` で作った撮影の印 —
 * ADR 0134)。送り手から任意の文字列を受けると、R2 のキーや配信のパスに知らない文字が混ざり、
 * 同じキーに別の中身を書かせることもできてしまう。
 */
export function planThumbnailUpload(
  sketch: Sketch,
  viewerId: number,
  revision: string | null,
  contentType: string | null,
  mark: string
): ThumbnailRejection | ThumbnailTarget {
  if (sketch.ownerId !== viewerId) {
    // 存在は漏らさない。他人の作品に対しては「無い」と同じ答えにする。
    return { status: 404, code: "not_found", message: "作品が見つかりません" };
  }
  if (sketch.gistId === null || sketch.currentRevision === null) {
    return {
      status: 409,
      code: "unsaved",
      message: "まだ保存されていない作品にはサムネイルを置けません",
    };
  }
  // 凍結した作品 (ADR 0026) の顔は、凍結した時点のものから変えない。
  if (sketch.gistDeletedAt !== null) {
    return {
      status: 409,
      code: "gist_deleted",
      message: "Gist が削除された作品にはサムネイルを置けません",
    };
  }
  if (revision === null || revision !== sketch.currentRevision) {
    return STALE_REVISION;
  }
  if (declaredMime(contentType) !== THUMBNAIL_MIME) {
    return {
      status: 415,
      code: "unsupported_type",
      message: `サムネイルは ${THUMBNAIL_MIME} だけを受け付けます`,
    };
  }

  const thumbnailId = formatThumbnailId(revision, mark);
  // 印はこちらが作る値だが、形の崩れたキーを R2 に書かないよう最後に確かめる。
  if (parseThumbnailId(thumbnailId) === null) {
    throw new Error(`サムネイルの識別子を作れません: ${thumbnailId}`);
  }
  return { sketchId: sketch.id, revision, thumbnailId };
}

/**
 * その作品のその版に、この人が動くサムネイルを置けるか (#268 / ADR 0042)。
 *
 * 静止画 (`planThumbnailUpload`) の条件に、形式 (MP4 か WebM。パラメータは落として見る) を
 * 足す。作者が撮影モードで撮った動き (#891 / ADR 0134) は**公開範囲を問わず**受ける —
 * 登録はめったに起きないので、頻度で絞る理由が無い (カードで動かすのは今どおり公開作品
 * だけ — `card.ts`)。
 *
 * `auto` (サムネイルがまだ無い作品の最初の 1 本を、保存の着地で自動で撮ったもの) は
 * **公開作品だけ**。自動の動画は一覧のカードのためで、限定公開の作品のために裏で撮っても
 * 誰にも見えない。
 */
export function planMotionUpload(
  sketch: Sketch,
  viewerId: number,
  revision: string | null,
  contentType: string | null,
  mark: string,
  auto = false
): ThumbnailRejection | MotionTarget {
  // 持ち主・保存済み・凍結・版の確かめは静止画と同じ。形式はここで見るので PNG として通す。
  const base = planThumbnailUpload(
    sketch,
    viewerId,
    revision,
    THUMBNAIL_MIME,
    mark
  );
  if (isThumbnailRejection(base)) return base;
  if (auto && sketch.visibility !== "public") {
    return {
      status: 409,
      code: "not_public",
      message: "動くサムネイルを自動で撮るのは公開作品だけです",
    };
  }
  const mime = contentType === null ? null : baseMime(contentType);
  if (!isMotionMime(mime)) {
    return {
      status: 415,
      code: "unsupported_type",
      message: "動くサムネイルは video/mp4 か video/webm だけを受け付けます",
    };
  }
  return {
    sketchId: base.sketchId,
    revision: base.revision,
    ref: { revision: base.thumbnailId, mime },
  };
}

/** 動画を受け付けたときの宛先。 */
export interface MotionTarget {
  readonly sketchId: string;
  /** 撮った版 (配信中の版)。 */
  readonly revision: string;
  /** 置く 1 本。`ref.revision` は識別子 (`<revision>~<撮影の印>` — ADR 0134)。 */
  readonly ref: { readonly revision: string; readonly mime: MotionMime };
}

/**
 * 受け取りのエンドポイントの `?layout=` を読む (撮ったときの見え方 — ADR 0040)。
 *
 * 無ければ null (測れなかった・この値を送らない古いエディタ)。**有るのに読めない値は
 * 断る** — 送るのは自分たちのエディタだけで、形が崩れているなら壊れた送り手か
 * 手で作った要求なので、黙って捨てずに 400 で知らせる。
 */
export function readUploadLayout(
  value: string | null
): { readonly layout: ThumbnailLayout | null } | ThumbnailRejection {
  if (value === null) return { layout: null };
  const layout = parseThumbnailLayout(value);
  if (layout === null) {
    return {
      status: 400,
      code: "invalid_layout",
      message: "サムネイルの見え方を読めません",
    };
  }
  return { layout };
}

/** 断りかどうか。 */
export function isThumbnailRejection(
  value:
    | ThumbnailRejection
    | ThumbnailTarget
    | MotionTarget
    | { readonly layout: unknown }
): value is ThumbnailRejection {
  return "status" in value;
}

/** `Content-Type` から形式だけを取り出す (`charset` などは落とす)。 */
function declaredMime(header: string | null): string | null {
  if (header === null) return null;
  return header.split(";")[0]?.trim().toLowerCase() ?? null;
}
