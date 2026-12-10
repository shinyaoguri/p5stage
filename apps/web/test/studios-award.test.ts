/**
 * 出された作品の印 (#533 / ADR 0093) の純関数: 誰に見せるか・誰が付けられるか・並べ方・入力。
 */

import { describe, expect, it } from "vitest";

import { awardsShown, canAward } from "../src/lib/studios/access";
import {
  AWARD_MAX_LENGTH,
  AWARD_RANK_MAX,
  orderByAward,
} from "../src/lib/studios/award";
import { StudioInputError, parseAward } from "../src/lib/studios/input";
import type { EntryAward } from "../src/lib/studios/studio";

describe("awardsShown", () => {
  it("主催には発表の前から見せる", () => {
    expect(awardsShown("host", null)).toBe(true);
    expect(awardsShown("host", 1)).toBe(true);
  });

  it("メンバーと非所属者には発表の後だけ", () => {
    for (const role of ["member", null] as const) {
      expect(awardsShown(role, null)).toBe(false);
      expect(awardsShown(role, 1)).toBe(true);
    }
  });
});

describe("canAward", () => {
  it("主催が、メンバーの出した行にだけ付けられる", () => {
    expect(canAward("host", "entry")).toBe(true);
    expect(canAward("host", "pick")).toBe(false);
    expect(canAward("member", "entry")).toBe(false);
    expect(canAward(null, "entry")).toBe(false);
  });
});

describe("orderByAward", () => {
  const item = (id: string, award: EntryAward | null) => ({ id, award });

  it("印のある行を並び順の番号の順に先頭へ、印の無い行は今の順で後ろへ", () => {
    const ordered = orderByAward([
      item("pick", null),
      item("a", { label: "入選", rank: 2 }),
      item("b", null),
      item("c", { label: "最優秀賞", rank: 1 }),
    ]);
    expect(ordered.map(({ id }) => id)).toEqual(["c", "a", "pick", "b"]);
  });

  it("同じ番号どうしは今の順のまま (並べ替えは安定)", () => {
    const ordered = orderByAward([
      item("a", { label: "入選", rank: 3 }),
      item("b", { label: "佳作", rank: 3 }),
      item("c", { label: "入選", rank: 3 }),
    ]);
    expect(ordered.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  });

  it("印がどれも無ければ並びは変わらない (見せない人の並びを変えない)", () => {
    const items = [item("x", null), item("y", null), item("z", null)];
    expect(orderByAward(items)).toEqual(items);
  });
});

describe("parseAward", () => {
  it("印と並び順を読み、前後の空白を落とす", () => {
    expect(parseAward({ award: "  最優秀賞 ", rank: 1 })).toEqual({
      label: "最優秀賞",
      rank: 1,
    });
  });

  it("null・省略・空白だけは「印を外す」で null", () => {
    expect(parseAward({ award: null })).toBeNull();
    expect(parseAward({})).toBeNull();
    expect(parseAward({ award: "   ", rank: 1 })).toBeNull();
  });

  it("上限ちょうどは通し、超えたら断る (文字数はコードポイントで数える)", () => {
    const longest = "賞".repeat(AWARD_MAX_LENGTH);
    expect(parseAward({ award: longest, rank: AWARD_RANK_MAX })).toEqual({
      label: longest,
      rank: AWARD_RANK_MAX,
    });
    // 絵文字は UTF-16 では 2 単位だが 1 文字に数える (表の CHECK の length と揃える)。
    expect(
      parseAward({ award: "🏆".repeat(AWARD_MAX_LENGTH), rank: 1 })?.label
    ).toBe("🏆".repeat(AWARD_MAX_LENGTH));
    expect(() =>
      parseAward({ award: "賞".repeat(AWARD_MAX_LENGTH + 1), rank: 1 })
    ).toThrow(StudioInputError);
  });

  it("改行や見えない文字、文字列でない印は断る", () => {
    expect(() => parseAward({ award: "最優秀\n賞", rank: 1 })).toThrow(
      StudioInputError
    );
    expect(() => parseAward({ award: "賞​", rank: 1 })).toThrow(
      StudioInputError
    );
    expect(() => parseAward({ award: 1, rank: 1 })).toThrow(StudioInputError);
  });

  it("並び順は 1〜99 の整数だけ。印を付けるときは必須", () => {
    for (const rank of [0, AWARD_RANK_MAX + 1, 1.5, "1", null, undefined]) {
      expect(() => parseAward({ award: "賞", rank })).toThrow(StudioInputError);
    }
  });
});
