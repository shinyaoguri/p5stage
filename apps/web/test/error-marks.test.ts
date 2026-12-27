import { describe, expect, it } from "vitest";
import { nearestLine } from "../src/scripts/editor/error-marks";

describe("nearestLine (#1294)", () => {
  it("上に行が増えたら、同じ中身の行へずれる", () => {
    expect(nearestLine(["// new", "a();", "b();"], "b();", 2)).toBe(3);
  });

  it("同じ中身の行がいくつもあれば、近いほうを選ぶ", () => {
    expect(nearestLine(["}", "a();", "}", "b();", "}"], "}", 4)).toBe(3);
  });

  it("書き換えた行は見つからない", () => {
    expect(nearestLine(["circle(radius);"], "circle(radiuss);", 1)).toBeNull();
  });
});
