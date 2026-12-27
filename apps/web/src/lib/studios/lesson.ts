/**
 * コレクションを教材として、読みながら書き換える (#1425 / ADR 1425) ための値。
 *
 * エディタの URL (`/edit?lesson=<スタジオ>.<コレクション>.<作品>`) と、その回の並びを返す
 * API (`GET /api/studios/:id/collections/:cid/lesson`) の形。D1 にも DOM にも触らない。
 */

import type { Visibility } from "../sketches/sketch";
import { isSketchId } from "../sketches/id";
import { isStudioId } from "./id";
import type { EntryKind } from "./studio";

/** 開いている回と、その中の 1 作。 */
export interface LessonRef {
  readonly studioId: string;
  readonly collectionId: string;
  readonly sketchId: string;
}

export const LESSON_PARAM = "lesson";

export function lessonParam(ref: LessonRef): string {
  return [ref.studioId, ref.collectionId, ref.sketchId].join(".");
}

/** 教材を読みながら書き換えるエディタの URL。 */
export function lessonPath(
  ref: LessonRef,
  options: { readonly fresh?: boolean } = {}
): string {
  return `/edit?${LESSON_PARAM}=${lessonParam(ref)}${options.fresh === true ? "&new" : ""}`;
}

export function lessonFromUrl(search: string): LessonRef | null {
  const parts = (new URLSearchParams(search).get(LESSON_PARAM) ?? "").split(
    "."
  );
  const [studioId = "", collectionId = "", sketchId = ""] = parts;
  return parts.length === 3 &&
    isStudioId(studioId) &&
    isStudioId(collectionId) &&
    isSketchId(sketchId)
    ? { studioId, collectionId, sketchId }
    : null;
}

/** 並びの 1 作。コードを伏せたピックと、見せる版の無い作品は入らない。 */
export interface LessonItem {
  readonly sketchId: string;
  readonly title: string;
  readonly author: string;
  readonly ownerLogin: string;
  /** 主催が置いた教材 (`pick`) か、メンバーが出した作品か。前後へは同じ種類だけを辿る。 */
  readonly kind: EntryKind;
  readonly revision: string;
  readonly visibility: Visibility;
  /**
   * この作品を元に、見ている人が既に保存した作品 (自分の作品ならそれ自身)。無ければ null。
   * 開き直したときに続きから書けるようにする。
   */
  readonly saved: string | null;
}

export interface Lesson {
  readonly title: string;
  /** 見ている人が、この回に作品を出す口を持つか (所属していて、受付を閉じていない)。 */
  readonly submits: boolean;
  readonly items: readonly LessonItem[];
}

/** 開いている作品と、前後の作品。並びに無ければ null。 */
export function lessonPosition(lesson: Lesson, sketchId: string) {
  const item = lesson.items.find((one) => one.sketchId === sketchId);
  if (item === undefined) return null;
  const order = lesson.items.filter(({ kind }) => kind === item.kind);
  const position = order.indexOf(item);
  return {
    item,
    position,
    length: order.length,
    previous: order[position - 1] ?? null,
    next: order[position + 1] ?? null,
  };
}
