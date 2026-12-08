/**
 * コレクションの雛形 (#276 / ADR 0060)。主催が配るお題の起点のコード。
 *
 * D1 にも DOM にも触らない純ロジック。何を雛形にできるか・「この雛形から始める」を
 * 誰に出すかを決める。
 */

import type { Sketch } from "../sketches/sketch";
import type { StudioRole } from "./studio";

/** 雛形にできない理由。呼び出し側は種類で HTTP に移す (文言で分岐させない)。 */
export type TemplateRejection = "not_found" | "not_saved" | "frozen";

export const TEMPLATE_REJECTION_MESSAGES: Record<TemplateRejection, string> = {
  not_found: "雛形にする作品が見つかりません",
  not_saved: "保存前の作品は雛形にできません",
  frozen: "Gist が消えて凍結した作品は雛形にできません",
};

/**
 * 作品を雛形にできるか。できなければ理由を返す。
 *
 * 雛形にできるのは、主催が見られる作品 (公開・限定公開・自分の作品 — URL を知っていれば
 * 見られる) のうち、派生させられるもの。削除した作品 (`getSketch` は null を返す)・
 * 保存前の作品・凍結した作品 (ADR 0026。派生させない) は断る。ピックの
 * 「誰の作品でも」と同じく、他人の作品も指せる。
 */
export function templateRejection(
  sketch: Pick<Sketch, "gistId" | "currentRevision" | "gistDeletedAt"> | null
): TemplateRejection | null {
  if (sketch === null) return "not_found";
  if (sketch.gistId === null || sketch.currentRevision === null) {
    return "not_saved";
  }
  if (sketch.gistDeletedAt !== null) return "frozen";
  return null;
}

/** スタジオのページに出す雛形の状態。 */
export interface TemplateState {
  /** 作品が削除された (tombstone — ADR 0026)。 */
  readonly deleted: boolean;
  /** Gist が消えて凍結した。 */
  readonly frozen: boolean;
}

/**
 * 「この雛形から始める」を出すか。
 *
 * 所属者 (主催とメンバー) にだけ出す — URL を知る人にも見せるスタジオ (`unlisted`) で、
 * 限定公開の雛形への導線を所属の外へ出さないため。雛形が削除・凍結されていれば出さない
 * (派生させられない。系譜は残す)。
 */
export function canStartFromTemplate(
  role: StudioRole | null,
  template: TemplateState
): boolean {
  return role !== null && !template.deleted && !template.frozen;
}
