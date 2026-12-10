/**
 * スタジオページの名簿を畳む規則 (#578)。
 *
 * 授業の人数 (40 人規模) で右の欄がページの下まで伸びないよう、閾値を超えたら先頭だけを
 * 出して残りを「ほか N 人」に畳む。「ほか 1 人」「ほか 2 人」のような畳む意味の無い
 * 畳み方をしないよう、出す数と閾値をずらしてある。
 */

import { describe, expect, it } from "vitest";

import {
  ROSTER_COLLAPSE_ABOVE,
  ROSTER_SHOWN_WHEN_COLLAPSED,
  splitRoster,
} from "../src/lib/studios/roster";

const people = (count: number): number[] =>
  Array.from({ length: count }, (_, index) => index + 1);

describe("splitRoster", () => {
  it("閾値は出す数より大きい (畳んでも 3 人以上を畳む)", () => {
    expect(ROSTER_COLLAPSE_ABOVE - ROSTER_SHOWN_WHEN_COLLAPSED).toBeGreaterThan(
      1
    );
  });

  it("誰もいなければ何も出さず、何も畳まない", () => {
    expect(splitRoster([])).toEqual({ shown: [], rest: [] });
  });

  it("閾値ちょうどまでは全員を出す", () => {
    const all = people(ROSTER_COLLAPSE_ABOVE);
    expect(splitRoster(all)).toEqual({ shown: all, rest: [] });
  });

  it("閾値を 1 人でも超えたら、先頭だけを出して残りを畳む", () => {
    const all = people(ROSTER_COLLAPSE_ABOVE + 1);
    const { shown, rest } = splitRoster(all);
    expect(shown).toEqual(all.slice(0, ROSTER_SHOWN_WHEN_COLLAPSED));
    expect(rest).toEqual(all.slice(ROSTER_SHOWN_WHEN_COLLAPSED));
  });

  it("授業の人数でも並びは変えない (出す分と畳む分をつなぐと元の並び)", () => {
    const all = people(40);
    const { shown, rest } = splitRoster(all);
    expect(shown).toHaveLength(ROSTER_SHOWN_WHEN_COLLAPSED);
    expect([...shown, ...rest]).toEqual(all);
  });
});
