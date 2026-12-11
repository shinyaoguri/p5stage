/**
 * 閲覧者へ中身を配るとき、どの道を通るかの判断 (Phase 2-4 / ADR 0011)。
 *
 * D1 にも R2 にも GitHub にも触らない純ロジック。**ここが「GitHub を叩くかどうか」を
 * 決める場所**なので、取得の都合から切り離して読めるようにしてある。
 */

import type { Sketch } from "./sketch";

/**
 * ポインタを確かめ直す間隔。
 *
 * 作者が GitHub 側で直接編集した場合、Gist に webhook が無いので (要件 6)
 * こちらから見に行くしかない。短くするほど追従は速いが、**変わっていれば**
 * レート制限を消費する (変わっていなければ 304 で無料)。自サービスからの保存は
 * 即座にポインタを進めるので、ここが効くのは GitHub で直接触られた作品だけ。
 */
export const REVALIDATE_AFTER_MS = 10 * 60 * 1000;

/** 中身をどう用意するか。 */
export type DeliveryPlan =
  /** まだ一度も保存していない。エラーではない。 */
  | { readonly kind: "unsaved" }
  /**
   * 作者が GitHub 側で消した (tombstone)。以後 GitHub を叩かない。
   *
   * 凍結した作品 (ADR 0026)。`revision` があれば、R2 のコピーから**最後の版を
   * 配り続ける** (作品の履歴は残す約束)。一度もコピーを持てなかった作品だけ `null` になる。
   */
  | { readonly kind: "deleted"; readonly revision: string | null }
  /**
   * コピーがある。`revalidate` が立っていれば裏で確かめ直す。
   *
   * `sealed` は配る版より新しい版を作者が持っていない (編集の回の途中でない — #679) か。
   * 途中ならコピーが失われていても GitHub から埋め直さない。埋め直しが取ってくるのは
   * **今の Gist** (= 作者の最新の、まだ伏せている版) なので。
   */
  | {
      readonly kind: "serve";
      readonly revision: string;
      readonly revalidate: boolean;
      readonly sealed: boolean;
    }
  /** コピーがまだ無い。GitHub から取って埋める。 */
  | { readonly kind: "fill" };

/**
 * 作品の今の状態から、通る道を決める。
 *
 * 配るのは**作品の顔** (`publishedRevision` — 最後に編集の回の区切りが付いた版。#679 /
 * ADR 0108)。作品ページは作者にも同じ HTML を返す (共有キャッシュ)。作者には開いた後の
 * 追い付き (`/api/sketches/:id/head`) で最新を見せる。
 */
export function planDelivery(sketch: Sketch, now: number): DeliveryPlan {
  if (sketch.gistId === null) return { kind: "unsaved" };
  if (sketch.gistDeletedAt !== null) {
    return { kind: "deleted", revision: sketch.publishedRevision };
  }
  if (sketch.publishedRevision === null) {
    // 保存はあるが、まだ一度も区切りが付いていない (最初の編集の回の途中)。作者以外には
    // 中身がまだ無い。GitHub から埋めると作者の最新が出てしまうので、未保存と同じに扱う。
    if (sketch.currentRevision !== null) return { kind: "unsaved" };
    return { kind: "fill" };
  }

  // 一度も確かめていないものは古いものと同じ扱いにする。確かめないまま配り続けると、
  // GitHub 側の削除にも編集にも永久に気付かない。
  const checkedAt = sketch.revisionCheckedAt;
  const stale = checkedAt === null || now - checkedAt >= REVALIDATE_AFTER_MS;

  return {
    kind: "serve",
    revision: sketch.publishedRevision,
    revalidate: stale,
    sealed: sketch.publishedRevision === sketch.currentRevision,
  };
}
