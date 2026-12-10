/**
 * スタジオページの名簿を畳む規則 (#578)。
 *
 * 授業の人数 (40 人規模) で右の欄がページの下まで伸びないよう、閾値を超えたら先頭だけを
 * 出し、残りは「ほか N 人」に畳む (`<details>` — JS が無くても開ける)。並びは変えない
 * (`loadStudioPage` の参加した順)。
 *
 * 出す数と閾値をずらすのは、「ほか 1 人」「ほか 2 人」のような、畳んでも短くならない
 * 畳み方をしないため。
 */

/** この人数までは全員を出す。 */
export const ROSTER_COLLAPSE_ABOVE = 12;

/** 畳むときに出しておく人数。 */
export const ROSTER_SHOWN_WHEN_COLLAPSED = 10;

/** 名簿を、出す分 (`shown`) と畳む分 (`rest`) に分ける。畳まなければ `rest` は空。 */
export function splitRoster<T>(members: readonly T[]): {
  shown: T[];
  rest: T[];
} {
  if (members.length <= ROSTER_COLLAPSE_ABOVE) {
    return { shown: [...members], rest: [] };
  }
  return {
    shown: members.slice(0, ROSTER_SHOWN_WHEN_COLLAPSED),
    rest: members.slice(ROSTER_SHOWN_WHEN_COLLAPSED),
  };
}
