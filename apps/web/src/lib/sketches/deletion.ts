/**
 * 作品の削除を受けるかの判断 (#165 / ADR 0026、#387 / ADR 0060)。
 *
 * D1 にも R2 にも触らない純ロジック (`thumbnail.ts` の `planThumbnailUpload` と同じ切り方)。
 *
 * **作者は凍結しているかに関わらず消せる** (ADR 0060)。凍結していない作品の Gist は
 * GitHub に残す — p5stage は利用者の GitHub に手を出さず、消すのは p5stage 側の作品だけ。
 */

/** 判断に要る作品の状態。tombstone のフラグ (`deletedAt`) は `Sketch` には載せていない。 */
export interface DeletionSubject {
  readonly ownerId: number;
  readonly deletedAt: number | null;
}

export type DeletionPlan =
  /** 消す。 */
  | { readonly kind: "delete" }
  /** もう消えている。押し直し・タブの重複で失敗にしない (冪等)。 */
  | { readonly kind: "already" }
  | {
      readonly kind: "reject";
      readonly status: 404;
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
  return { kind: "delete" };
}
