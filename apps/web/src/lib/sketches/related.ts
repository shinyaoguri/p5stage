/**
 * 作品ページの関連作品 (UI 刷新 U-5 → ドロワー — ADR 0079)。見終えた人の次の行き先。
 *
 * 棚は 2 つで、上から「同じ作者の他の作品」「同じタグの作品」。派生は、この上に系譜の木で
 * 出す (`lineage.ts` — #1372)。どれも公開作品だけで、同じ作品が 2 か所に出ない (選定の条件は
 * `store.ts` の `listOtherPublicSketchesByOwner` にまとめてある)。
 *
 * **空の棚は出さない** (見出しだけの棚を並べない)。どちらも空なら空の配列。
 */

import { toSketchCards, type SketchCard } from "./card";
import { userPath } from "./content";
import type { SketchWithOwner } from "./sketch";
import {
  listOtherPublicSketchesByOwner,
  listPublicSketchesSharingTags,
} from "./store";

/** 1 つの棚に並べる件数。横長の小カードで、広い画面の高さにおよそ収まる数。 */
export const RELATED_SHELF_LIMIT = 6;

export type RelatedShelfKind = "owner" | "tag";

export interface RelatedShelf {
  readonly kind: RelatedShelfKind;
  readonly cards: readonly SketchCard[];
  /** 棚の続きを見る先 (「すべて見る」)。無ければ null。 */
  readonly moreHref: string | null;
}

/** 関連作品を引く元になる作品の値。 */
type RelatedSubject = Pick<SketchWithOwner, "id" | "ownerId" | "ownerLogin">;

/**
 * 関連作品の棚を引いて組み立てる。並びは表示の順 (上から)。
 *
 * 2 本の問い合わせは互いに依存しないので並べて投げる。
 */
export async function loadRelatedShelves(
  db: D1Database,
  sketch: RelatedSubject,
  thumbnailOrigin: string | null,
  showLive: boolean,
  limit: number = RELATED_SHELF_LIMIT
): Promise<RelatedShelf[]> {
  const [byOwner, byTag] = await Promise.all([
    listOtherPublicSketchesByOwner(db, sketch.ownerId, sketch.id, limit),
    listPublicSketchesSharingTags(db, sketch.id, sketch.ownerId, limit),
  ]);

  const shelves: RelatedShelf[] = [
    {
      kind: "owner",
      cards: toSketchCards(byOwner, thumbnailOrigin, showLive),
      // 棚が満ちているときだけ、続きがありうるので作者のページへ送る。
      moreHref: byOwner.length >= limit ? userPath(sketch.ownerLogin) : null,
    },
    {
      kind: "tag",
      cards: toSketchCards(byTag, thumbnailOrigin, showLive),
      // 続きはタグごとの一覧にあるが、タグは複数ありうるので 1 つに決めない
      // (タグのリンクは本文のタグの行にある)。
      moreHref: null,
    },
  ];
  return shelves.filter((shelf) => shelf.cards.length > 0);
}
