/**
 * 出された作品に主催が付ける受賞などの印 (#533 / ADR 0093)。
 *
 * D1 にも DOM にも触らない。誰に見せるか (`awardsShown`) と誰が付けられるか (`canAward`) は
 * `access.ts` が持ち、ここは上限と並べ方だけを持つ。
 */

import type { EntryAward } from "./studio";

/** 印の長さの上限 (コードポイント)。カードの下の 1 行に収まる程度。表の CHECK と揃える。 */
export const AWARD_MAX_LENGTH = 20;

/** 印の並び順の上限。表の CHECK と揃える。 */
export const AWARD_RANK_MAX = 99;

/**
 * 印のある行を並び順の番号の小さい順に先頭へまとめ、印の無い行はその後ろに今の順で並べる。
 * 同じ番号の行どうしは今の順 (ピックが先、あとは出した順) のまま。
 *
 * 主催が並べ替えた行 (`placed` — #1417) は、印より主催の決めた順を優先して先頭に残す。
 *
 * 呼び出し側は、印を見せる人 (`awardsShown`) にだけ使う。見せない人の並びを変えると、
 * 印を伏せても結果が漏れる。
 */
export function orderByAward<
  T extends { readonly award: EntryAward | null; readonly placed?: boolean },
>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const placed =
        Number(b.item.placed === true) - Number(a.item.placed === true);
      if (placed !== 0) return placed;
      if (a.item.placed === true) return a.index - b.index;
      const rankA = a.item.award?.rank ?? Number.POSITIVE_INFINITY;
      const rankB = b.item.award?.rank ?? Number.POSITIVE_INFINITY;
      if (rankA !== rankB) return rankA < rankB ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}
