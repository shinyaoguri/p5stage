/**
 * スタジオで誰が何を見られ、何をできるか (#207 / #282)。
 *
 * D1 にも DOM にも触らない純関数。ページと API はここの答えに従うだけにして、
 * **判定の規則を呼び出し側に散らさない** (1 か所でも書き忘れると、非所属者に
 * 限定公開の作品が並ぶ)。
 *
 * 立場 (`role`) の null は「所属していない」(未ログインを含む)。非所属者には
 * スタジオの存在ごと見せない (呼び出し側は 404 に倒す)。
 */

import type { EntryKind, StudioCollection, StudioRole } from "./studio";

/** スタジオページを見られるか。所属者だけ。受付を閉じたスタジオも所属者は読める。 */
export function canViewStudio(role: StudioRole | null): boolean {
  return role !== null;
}

/** スタジオの編集・コレクションの作成・招待 URL の再発行ができるか。主催だけ。 */
export function canManageStudio(role: StudioRole | null): boolean {
  return role === "host";
}

/** 作品を出せるかの判定に要る、出し先の状態。 */
export interface EntryTarget {
  readonly studioArchivedAt: number | null;
  readonly collectionDraft: boolean;
}

/** 作品を出せるかの判定に要る、作品の状態。 */
export interface EntrySketch {
  readonly ownerId: number;
  /** 出す版。保存前の作品は null。 */
  readonly currentRevision: string | null;
}

export type EntryDecision =
  | { readonly allowed: true; readonly kind: EntryKind }
  | {
      readonly allowed: false;
      readonly reason:
        "not_member" | "archived" | "not_visible" | "not_owner" | "not_saved";
    };

/**
 * 作品をコレクションに出せるか。出せるなら、何として置くか。
 *
 * - 所属者だけ。受付を閉じたスタジオには出せない
 * - メンバーは自分の作品だけを entry として出す。準備中のコレクションは
 *   メンバーには存在しないので出せない
 * - 主催は誰の作品でも pick として置ける (自分の作品もピックになる)
 * - 保存前の作品は出せない (版が無いと「何を出したか」を残せない)
 *
 * 締切は見ない。締切後も受けて、締切後の印で示す (`isAfterDeadline`)。
 */
export function canAddEntry(
  role: StudioRole | null,
  viewerId: number,
  target: EntryTarget,
  sketch: EntrySketch
): EntryDecision {
  if (role === null) return { allowed: false, reason: "not_member" };
  if (target.studioArchivedAt !== null) {
    return { allowed: false, reason: "archived" };
  }
  if (!isCollectionVisible(role, target.collectionDraft)) {
    return { allowed: false, reason: "not_visible" };
  }
  if (role === "member" && sketch.ownerId !== viewerId) {
    return { allowed: false, reason: "not_owner" };
  }
  if (sketch.currentRevision === null) {
    return { allowed: false, reason: "not_saved" };
  }
  return {
    allowed: true,
    kind: role === "host" ? "pick" : "entry",
  };
}

/**
 * 出した作品を取り下げられるか。
 *
 * メンバーは自分が出したものだけ、主催は誰のものでも外せる。受付を閉じたスタジオでは
 * 出せないのと同じく外せない (集まりの記録として固まっている)。
 */
export function canWithdraw(
  role: StudioRole | null,
  viewerId: number,
  studioArchivedAt: number | null,
  addedBy: number
): boolean {
  if (role === null || studioArchivedAt !== null) return false;
  return role === "host" || addedBy === viewerId;
}

/**
 * 締切の後に出された作品か。締切ちょうどは間に合った扱い、締切なしは遅れようがない。
 *
 * 保存せずに読むたびに求める。締切を後から動かしても印が付け直される。
 */
export function isAfterDeadline(
  addedAt: number,
  deadlineAt: number | null
): boolean {
  return deadlineAt !== null && addedAt > deadlineAt;
}

function isCollectionVisible(role: StudioRole, draft: boolean): boolean {
  return !draft || role === "host";
}

/**
 * その立場に見えるコレクションだけを残す。並びは保つ。
 *
 * 準備中 (draft) は主催にだけ。非所属者には何も見せない。
 */
export function visibleCollections<T extends Pick<StudioCollection, "draft">>(
  role: StudioRole | null,
  collections: readonly T[]
): T[] {
  if (role === null) return [];
  return collections.filter((collection) =>
    isCollectionVisible(role, collection.draft)
  );
}
