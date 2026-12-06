/**
 * 締切と `datetime-local` の値の行き来 (#207)。
 *
 * どちらの向きも実行環境の時刻帯で読むので、期待値も同じ時刻帯の `Date` で組む。
 */

import { describe, expect, it } from "vitest";

import {
  deadlineFromLocalValue,
  deadlineToLocalValue,
} from "../src/lib/classes/deadline";

describe("deadlineFromLocalValue", () => {
  it("入力欄の値をその時刻帯のエポックミリ秒に直す", () => {
    expect(deadlineFromLocalValue("2027-04-10T23:59")).toBe(
      new Date(2027, 3, 10, 23, 59).getTime()
    );
  });

  it("秒の付いた値も読む", () => {
    expect(deadlineFromLocalValue("2027-04-10T23:59:30")).toBe(
      new Date(2027, 3, 10, 23, 59, 30).getTime()
    );
  });

  it("空は締切なし", () => {
    expect(deadlineFromLocalValue("")).toBeNull();
    expect(deadlineFromLocalValue("  ")).toBeNull();
  });

  it("形の違う値は読めない (undefined)", () => {
    expect(deadlineFromLocalValue("2027/04/10 23:59")).toBeUndefined();
    expect(deadlineFromLocalValue("2027-04-10")).toBeUndefined();
    expect(deadlineFromLocalValue("tomorrow")).toBeUndefined();
  });

  it("存在しない日を翌月へ繰り越さずに断る", () => {
    expect(deadlineFromLocalValue("2027-02-30T12:00")).toBeUndefined();
    expect(deadlineFromLocalValue("2027-13-01T12:00")).toBeUndefined();
  });
});

describe("deadlineToLocalValue", () => {
  it("分までの入力欄の値にする", () => {
    expect(deadlineToLocalValue(new Date(2027, 0, 5, 9, 3, 45).getTime())).toBe(
      "2027-01-05T09:03"
    );
  });

  it("締切なしは空", () => {
    expect(deadlineToLocalValue(null)).toBe("");
  });

  it("行って戻ると同じ値になる", () => {
    const value = "2027-12-31T00:00";
    const at = deadlineFromLocalValue(value);
    expect(at).toBeTypeOf("number");
    expect(deadlineToLocalValue(at as number)).toBe(value);
  });
});
