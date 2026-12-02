/**
 * クラスで誰が何を見られ、何をできるか (#207)。
 *
 * D1 にも DOM にも触らない純関数。ページと API はここの答えに従うだけにして、
 * **判定の規則を呼び出し側に散らさない** (1 か所でも書き忘れると、非所属者に
 * 限定公開の作品が並ぶ)。
 *
 * 立場 (`role`) の null は「所属していない」(未ログインを含む)。非所属者には
 * クラスの存在ごと見せない (呼び出し側は 404 に倒す)。
 */

import type { ClassCollection, ClassRole, SubmissionKind } from "./class";

/** クラスページを見られるか。所属者だけ。閉じたクラスも所属者は読める。 */
export function canViewClass(role: ClassRole | null): boolean {
  return role !== null;
}

/** クラスの編集・コレクションの作成・招待 URL の再発行ができるか。教員だけ。 */
export function canManageClass(role: ClassRole | null): boolean {
  return role === "teacher";
}

/** 提出の判定に要る、提出先の状態。 */
export interface SubmitTarget {
  readonly classArchivedAt: number | null;
  readonly collectionDraft: boolean;
}

/** 提出の判定に要る、作品の状態。 */
export interface SubmitSketch {
  readonly ownerId: number;
  /** 出す版。保存前の作品は null。 */
  readonly currentRevision: string | null;
}

export type SubmitDecision =
  | { readonly allowed: true; readonly kind: SubmissionKind }
  | {
      readonly allowed: false;
      readonly reason:
        "not_member" | "archived" | "not_visible" | "not_owner" | "not_saved";
    };

/**
 * 作品をコレクションに出せるか。出せるなら、何として置くか。
 *
 * - 所属者だけ。閉じたクラスには出せない
 * - 学生は自分の作品だけを submission として出す。準備中のコレクションは
 *   学生には存在しないので出せない
 * - 教員は誰の作品でも example として置ける (自分の作品も例になる)
 * - 保存前の作品は出せない (版が無いと「何を出したか」を残せない)
 *
 * 締切は見ない。締切後も受けて、Late の印で示す (`isLate`)。
 */
export function canSubmit(
  role: ClassRole | null,
  viewerId: number,
  target: SubmitTarget,
  sketch: SubmitSketch
): SubmitDecision {
  if (role === null) return { allowed: false, reason: "not_member" };
  if (target.classArchivedAt !== null) {
    return { allowed: false, reason: "archived" };
  }
  if (!isCollectionVisible(role, target.collectionDraft)) {
    return { allowed: false, reason: "not_visible" };
  }
  if (role === "student" && sketch.ownerId !== viewerId) {
    return { allowed: false, reason: "not_owner" };
  }
  if (sketch.currentRevision === null) {
    return { allowed: false, reason: "not_saved" };
  }
  return {
    allowed: true,
    kind: role === "teacher" ? "example" : "submission",
  };
}

/**
 * 出した作品を取り下げられるか。
 *
 * 学生は自分が出したものだけ、教員は誰のものでも外せる。閉じたクラスでは
 * 出せないのと同じく外せない (授業の記録として固まっている)。
 */
export function canWithdraw(
  role: ClassRole | null,
  viewerId: number,
  classArchivedAt: number | null,
  submittedBy: number
): boolean {
  if (role === null || classArchivedAt !== null) return false;
  return role === "teacher" || submittedBy === viewerId;
}

/**
 * 締切に遅れた提出か。締切ちょうどは間に合った扱い、締切なしは遅れようがない。
 *
 * 保存せずに読むたびに求める。締切を後から動かしても印が付け直される。
 */
export function isLate(
  submittedAt: number,
  deadlineAt: number | null
): boolean {
  return deadlineAt !== null && submittedAt > deadlineAt;
}

function isCollectionVisible(role: ClassRole, draft: boolean): boolean {
  return !draft || role === "teacher";
}

/**
 * その立場に見えるコレクションだけを残す。並びは保つ。
 *
 * 準備中 (draft) は教員にだけ。非所属者には何も見せない。
 */
export function visibleCollections<T extends Pick<ClassCollection, "draft">>(
  role: ClassRole | null,
  collections: readonly T[]
): T[] {
  if (role === null) return [];
  return collections.filter((collection) =>
    isCollectionVisible(role, collection.draft)
  );
}
