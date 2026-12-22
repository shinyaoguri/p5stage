/**
 * 編集の回の途中の版 (区切りが付いていない版 — #679 / ADR 0108) を、誰に見せてよいか。
 *
 * 見せてよいのは**作者本人**と、**ライブ中の作品を見ている人** (ライブは「作業中を見せる」と
 * 作者が選ぶ行為 — ADR 0108 決定 2)。それ以外には最後に区切りが付いた版 (作品の顔) までを
 * 見せる。D1 にも要求にも触らない純ロジック (要求から利用者を引くのは `viewerIdOf`)。
 */

import { isStudioLive, showsLiveMark } from "../live/presence";
import { seesStudioLive, studioTieFor } from "../studios/live-tie";

import { faceOf, latestAsFace, type Sketch } from "./sketch";

/** 作品のうち、ライブ中であることを表す部分。 */
export type LiveFlags = Pick<
  Sketch,
  "liveSince" | "studioLiveSince" | "studioLiveAuto"
>;

/**
 * ライブを見せてよくない相手に渡す姿 (#1182)。旗を外すと、このファイルの判断も `showsLiveMark`
 * などの判断も「ライブでない作品」の答えになる。`view` が偽ならすべて、`studioView` だけが偽なら
 * スタジオの所属者に見せる回だけを外す。見せてよいかは `lib/live/release.ts` が決める。
 */
export function withoutLive<T extends LiveFlags>(
  sketch: T,
  access: { readonly view: boolean; readonly studioView: boolean }
): T {
  if (access.view && access.studioView) return sketch;
  return {
    ...sketch,
    liveSince: access.view ? sketch.liveSince : null,
    studioLiveSince: null,
    studioLiveAuto: false,
  };
}

/** ライブをまったく見せないとき ({@link withoutLive} に渡す)。画面は `locals.hideLive` で選ぶ。 */
export const LIVE_HIDDEN = { view: false, studioView: false } as const;

/** 作者の最新 (伏せている版を含む) まで見せてよい相手か。`viewerId` は未ログインなら null。 */
export function seesLatest(
  sketch: Pick<
    Sketch,
    "ownerId" | "visibility" | "currentRevision" | "gistDeletedAt" | "liveSince"
  >,
  viewerId: number | null
): boolean {
  return (
    (viewerId !== null && viewerId === sketch.ownerId) || showsLiveMark(sketch)
  );
}

/** {@link hasViewerRevision} の判断に要る作品の状態。 */
export type ViewerRevisionSubject = Pick<
  Sketch,
  | "visibility"
  | "currentRevision"
  | "publishedRevision"
  | "gistDeletedAt"
  | "liveSince"
>;

/**
 * 作者以外に見える版があるか (#704)。最初の編集の回の途中で顔がまだ無い作品は、ライブ中で
 * なければ、作者以外には未保存と同じに見える。{@link viewerFaceOf} の版が非 null になる条件。
 */
export function hasViewerRevision(sketch: ViewerRevisionSubject): boolean {
  return sketch.publishedRevision !== null || showsLiveMark(sketch);
}

/**
 * 作者以外の誰にでも見せる姿 (一覧のカード・作品ページ)。**ライブ中は作者の最新**、
 * それ以外は作品の顔 (最後に区切りが付いた版)。
 *
 * ライブ中は編集の回の途中の版も見せる (ADR 0108 決定 2)。最初の編集の回の途中で
 * ライブを始めた作品は顔がまだ無いので、最新を出さないと中身の無いカードになる。
 */
export function viewerFaceOf<T extends Sketch>(sketch: T): T {
  return faceOf(showsLiveMark(sketch) ? latestAsFace(sketch) : sketch);
}

/**
 * `seesLatest` に、スタジオの所属者を足したもの (#858 / ADR 0131)。
 *
 * スタジオの所属者にだけ見せるライブ中 (`isStudioLive`) なら、作品に結び付いた所属者にも
 * 編集中の版を見せる。作者が選んだ回なら結び付いた所属者、コレクションの「作業中を見せ合う」で
 * 自動で立った回 (#859) なら見せ合うコレクションで結び付いた所属者だけ (`seesStudioLive`)。
 * 結び付きを引くのは旗が立っていて、作者でも公開のライブでもないときだけ — ほとんどの要求は
 * D1 をこれ以上引かない。
 *
 * 呼ぶのは作者向けの最新を返す経路 (`/head`・版の API) だけ。作品ページの HTML は共有
 * キャッシュに載るので出し分けない (所属者もページを開いた後の追い付きで最新を見る)。
 */
export async function viewerSeesLatest(
  db: D1Database,
  sketch: Pick<
    Sketch,
    | "id"
    | "ownerId"
    | "visibility"
    | "currentRevision"
    | "gistDeletedAt"
    | "liveSince"
    | "studioLiveSince"
    | "studioLiveAuto"
    | "forkedFromSketchId"
  >,
  viewerId: number | null
): Promise<boolean> {
  if (seesLatest(sketch, viewerId)) return true;
  if (viewerId === null || !isStudioLive(sketch)) return false;
  return seesStudioLive(
    await studioTieFor(db, sketch, viewerId),
    sketch.studioLiveAuto
  );
}
