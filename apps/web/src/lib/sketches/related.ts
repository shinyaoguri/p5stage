/**
 * 作品ページの関連作品 (UI 刷新 U-5 → ドロワー — ADR 0079)。見終えた人の次の行き先。
 *
 * 棚は 3 つで、上から「この作品の派生」「同じ作者の他の作品」「同じタグの作品」。
 * どれも公開作品だけで、同じ作品が 2 つの棚に出ない (選定の条件は `store.ts` の
 * `listPublicDerivatives` にまとめてある)。
 *
 * **空の棚は出さない** (見出しだけの棚を並べない)。3 つとも空なら空の配列で、
 * ページはドロワーに関連作品の節ごと出さない。
 */

import { toSketchCards, type SketchCard } from "./card";
import { userPath } from "./content";
import type { SketchWithOwner } from "./sketch";
import {
  listOtherPublicSketchesByOwner,
  listPublicDerivatives,
  listPublicSketchesSharingTags,
} from "./store";

/** 1 つの棚に並べる件数。横長の小カードで、広い画面の高さにおよそ収まる数。 */
export const RELATED_SHELF_LIMIT = 6;

export type RelatedShelfKind = "derivatives" | "owner" | "tag";

export interface RelatedShelf {
  readonly kind: RelatedShelfKind;
  readonly heading: string;
  readonly cards: readonly SketchCard[];
  /** 棚の続きを見る先 (「すべて見る」)。無ければ null。 */
  readonly moreHref: string | null;
}

/** 関連作品を引く元になる作品の値。 */
type RelatedSubject = Pick<SketchWithOwner, "id" | "ownerId" | "ownerLogin">;

/**
 * 関連作品の棚を引いて組み立てる。並びは表示の順 (上から)。
 *
 * 3 本の問い合わせは互いに依存しないので並べて投げる。
 */
export async function loadRelatedShelves(
  db: D1Database,
  sketch: RelatedSubject,
  thumbnailOrigin: string | null,
  showLive: boolean,
  limit: number = RELATED_SHELF_LIMIT
): Promise<RelatedShelf[]> {
  const [derivatives, byOwner, byTag] = await Promise.all([
    listPublicDerivatives(db, sketch.id, limit),
    listOtherPublicSketchesByOwner(db, sketch.ownerId, sketch.id, limit),
    listPublicSketchesSharingTags(db, sketch.id, sketch.ownerId, limit),
  ]);

  const shelves: RelatedShelf[] = [
    {
      kind: "derivatives",
      heading: "この作品の派生",
      cards: toSketchCards(derivatives, thumbnailOrigin, showLive),
      moreHref: null,
    },
    {
      kind: "owner",
      heading: `${sketch.ownerLogin} の他の作品`,
      cards: toSketchCards(byOwner, thumbnailOrigin, showLive),
      // 棚が満ちているときだけ、続きがありうるので作者のページへ送る。
      moreHref: byOwner.length >= limit ? userPath(sketch.ownerLogin) : null,
    },
    {
      kind: "tag",
      heading: "同じタグの作品",
      cards: toSketchCards(byTag, thumbnailOrigin, showLive),
      // 続きはタグごとの一覧にあるが、タグは複数ありうるので 1 つに決めない
      // (タグのリンクは本文のタグの行にある)。
      moreHref: null,
    },
  ];
  return shelves.filter((shelf) => shelf.cards.length > 0);
}
