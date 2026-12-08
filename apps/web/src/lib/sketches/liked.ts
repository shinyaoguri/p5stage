/**
 * 「いいねした作品」の一覧のページ送り (#201 / ADR 0033 の決定 6)。
 *
 * D1 にも DOM にも触らない純ロジック。ほかの一覧 (`page-cursor.ts`) と違うのは
 * **並びの鍵**だけ — 作品の更新順ではなく、いいねした順に並べる。作品が後から
 * 更新されても、自分がいいねした順の並びは動かない。
 *
 * カーソルの形 (`?before=<時刻>.<作品 ID>`) はほかの一覧のものをそのまま使う
 * (読み取り・URL の組み立て・無限スクロールを作り直さない)。**時刻の欄に入るのが
 * いいねした時刻**になる点だけが違うので、切る関数をここに分けてある。
 */

import type { Page } from "./page-cursor";
import type { SketchWithOwner } from "./sketch";

/** いいねした作品 1 件。カードに出す作品と、並びの鍵になるいいねした時刻。 */
export interface LikedSketch extends SketchWithOwner {
  readonly likedAt: number;
}

/**
 * `LIMIT 件数 + 1` で引いた行を 1 ページに切る (`toPage` のいいね版)。
 *
 * カーソルは**このページに載せた最後の作品のいいねした時刻**から作る。作品の
 * `updatedAt` を鍵にすると、問い合わせの並び (`created_at DESC`) と食い違い、
 * ページの境目で作品が抜けたり 2 度出たりする。
 */
export function toLikedPage(
  rows: readonly LikedSketch[],
  limit: number
): Page<LikedSketch> {
  if (rows.length <= limit) return { items: rows, next: null };

  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next: last === undefined ? null : { updatedAt: last.likedAt, id: last.id },
  };
}
