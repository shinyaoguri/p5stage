/**
 * 作品の削除を受けるかの判断 (#165 / ADR 0026)。
 *
 * D1 にも R2 にも触らない純ロジック (`thumbnail.ts` の `planThumbnailUpload` と同じ切り方)。
 *
 * **消せるのは凍結した作品だけ。** 凍結していない作品を消すと、GitHub に残る Gist を
 * どうするかという別の判断が要る (残せば「消したのに Gist は残る」、消せば利用者の
 * GitHub に手を出す)。凍結した作品の Gist はもう無いので、その判断が要らない。
 */

/** 判断に要る作品の状態。墓石の印 (`deletedAt`) は `Sketch` には載せていない。 */
export interface DeletionSubject {
  readonly ownerId: number;
  readonly gistDeletedAt: number | null;
  readonly deletedAt: number | null;
}

export type DeletionPlan =
  /** 消す。 */
  | { readonly kind: "delete" }
  /** もう消えている。押し直し・タブの重複で失敗にしない (冪等)。 */
  | { readonly kind: "already" }
  | {
      readonly kind: "reject";
      readonly status: 404 | 409;
      readonly code: string;
      readonly message: string;
    };

export function planSketchDeletion(
  sketch: DeletionSubject | null,
  viewerId: number
): DeletionPlan {
  // 他人の作品は「無い」と同じ答えにする (存在を漏らさない)。
  if (sketch === null || sketch.ownerId !== viewerId) {
    return {
      kind: "reject",
      status: 404,
      code: "not_found",
      message: "作品が見つかりません",
    };
  }
  if (sketch.deletedAt !== null) return { kind: "already" };
  if (sketch.gistDeletedAt === null) {
    return {
      kind: "reject",
      status: 409,
      code: "not_frozen",
      message: "削除できるのは、GitHub 上で Gist が削除された作品だけです",
    };
  }
  return { kind: "delete" };
}
