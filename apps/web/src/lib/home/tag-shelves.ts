/**
 * トップページの「タグから」の棚 (#453)。
 *
 * 公開作品によく付いているタグの上位を、それぞれ「`#tag` の見出し + 作品の 1 行」の
 * 棚にする。棚にしなかった残りの人気タグは、チップでタグ別の一覧 (`/tags/<tag>`) へ送る。
 *
 * **作品の少ないタグは棚にしない** (`MIN_SHELF_CARDS` 未満)。数枚しか無い棚を並べると、
 * 入口に「作品が少ない」ことを見せる — ライブの棚 (0 件なら出さない) と同じ扱い。
 * 少ないタグもチップには残す (押した先のタグ別の一覧には作品がある)。
 *
 * 選定は `listPopularTags` と `listPublicSketchesByTag` のまま (公開・書き出し済み・凍結なし)。
 * 限定公開の作品はタグを持てるが、ここには出ない。
 */

import { toSketchCards, type SketchCard } from "../sketches/card";
import { listPopularTags, listPublicSketchesByTag } from "../sketches/store";

/** 棚にするタグの数。 */
export const TAG_SHELF_COUNT = 3;

/** 1 つの棚に並べる作品の数 (広い画面の 1 行 = 8 列)。 */
export const TAG_SHELF_LIMIT = 8;

/**
 * 棚にする最少の作品数。狭い画面の 1 行 (4 列) を埋められること。
 * これに満たないタグはチップだけに回す。
 */
export const MIN_SHELF_CARDS = 4;

/** 棚の下に並べるチップの数 (棚にしたタグを除いて)。 */
export const TAG_CHIP_COUNT = 12;

export interface TagShelf {
  readonly tag: string;
  /** そのタグが付いた公開作品の数 (見出しの横のメタ情報)。 */
  readonly count: number;
  readonly cards: readonly SketchCard[];
}

export interface TagShelves {
  readonly shelves: readonly TagShelf[];
  /** 棚にしなかった人気タグ (人気の順)。 */
  readonly chips: readonly string[];
}

export async function loadTagShelves(
  db: D1Database,
  thumbnailOrigin: string | null
): Promise<TagShelves> {
  const popular = await listPopularTags(db, TAG_SHELF_COUNT + TAG_CHIP_COUNT);
  const candidates = popular
    .filter((entry) => entry.count >= MIN_SHELF_CARDS)
    .slice(0, TAG_SHELF_COUNT);

  const pages = await Promise.all(
    candidates.map((entry) =>
      listPublicSketchesByTag(db, entry.tag, TAG_SHELF_LIMIT)
    )
  );
  // 数えた後に作品が外れることもある (凍結・非公開化)。並べる段でも線を引く。
  const shelves = candidates
    .map((entry, index) => ({
      tag: entry.tag,
      count: entry.count,
      cards: toSketchCards(pages[index]?.items ?? [], thumbnailOrigin),
    }))
    .filter((shelf) => shelf.cards.length >= MIN_SHELF_CARDS);

  const shelved = new Set(shelves.map((shelf) => shelf.tag));
  const chips = popular
    .map((entry) => entry.tag)
    .filter((tag) => !shelved.has(tag))
    .slice(0, TAG_CHIP_COUNT);

  return { shelves, chips };
}
