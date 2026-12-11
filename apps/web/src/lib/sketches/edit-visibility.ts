/**
 * 編集の回の途中の版 (区切りが付いていない版 — #679 / ADR 0108) を、誰に見せてよいか。
 *
 * 見せてよいのは**作者本人**と、**ライブ中の作品を見ている人** (ライブは「作業中を見せる」と
 * 作者が選ぶ行為 — ADR 0108 決定 2)。それ以外には最後に区切りが付いた版 (作品の顔) までを
 * 見せる。D1 にも要求にも触らない純ロジック (要求から利用者を引くのは `viewerIdOf`)。
 */

import { showsLiveMark } from "../live/presence";

import type { Sketch } from "./sketch";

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
