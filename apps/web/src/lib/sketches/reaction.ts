/**
 * いいねを受けるかの判断 (#201 / ADR 0033 の決定 1)。
 *
 * D1 に触らない純ロジック (`deletion.ts` の `planSketchDeletion` と同じ切り方)。
 *
 * **付けるのと外すのとで条件が違う。** 付けられない作品 (凍結・未保存) でも、
 * 既に付けたものを外すのは断らない — 押した人が取り消せない状態を作らない。
 */

import {
  hasViewerRevision,
  type ViewerRevisionSubject,
} from "./edit-visibility";

/** 判断に要る作品の状態。tombstone (削除済み) は `null` として渡す。 */
export interface ReactionSubject extends ViewerRevisionSubject {
  readonly ownerId: number;
}

export type ReactionAction = "add" | "remove";

export type ReactionPlan =
  | { readonly kind: "apply" }
  | {
      readonly kind: "reject";
      readonly status: 404 | 409 | 422;
      readonly code: string;
      readonly message: string;
    };

export function planReaction(
  sketch: ReactionSubject | null,
  viewerId: number,
  action: ReactionAction
): ReactionPlan {
  if (sketch === null) {
    return {
      kind: "reject",
      status: 404,
      code: "not_found",
      message: "作品が見つかりません",
    };
  }
  // 自分の作品は付けるのも外すのも断る (付いていることが無いので、外す必要も無い)。
  if (sketch.ownerId === viewerId) {
    return {
      kind: "reject",
      status: 422,
      code: "own_sketch",
      message: "自分の作品にはいいねできません",
    };
  }
  if (action === "remove") return { kind: "apply" };

  // Gist が消えて凍結した作品 (ADR 0026)。作者が削除するかもしれない作品に反応を積まない。
  if (sketch.gistDeletedAt !== null) {
    return {
      kind: "reject",
      status: 409,
      code: "frozen",
      message: "この作品の Gist は削除されたため、いいねできません",
    };
  }
  // 作者以外に見える版がまだ無い作品 (未保存・最初の編集の回の途中) は、押す人には
  // 作品ページが「まだ保存されていない」に見える (#704)。
  if (!hasViewerRevision(sketch)) {
    return {
      kind: "reject",
      status: 409,
      code: "not_saved",
      message: "この作品はまだ保存されていないので、いいねできません",
    };
  }
  return { kind: "apply" };
}
