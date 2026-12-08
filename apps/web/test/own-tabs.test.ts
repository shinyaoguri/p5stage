import { describe, expect, it } from "vitest";

import { isProfileOwner } from "../src/lib/users/own-tabs";

describe("プロフィールの持ち主か (#426)", () => {
  it("login が一致すれば本人", () => {
    expect(isProfileOwner("octocat", "octocat")).toBe(true);
  });

  it("大文字小文字は区別しない (GitHub の login と同じ)", () => {
    expect(isProfileOwner("OctoCat", "octocat")).toBe(true);
  });

  it("別の人は本人ではない", () => {
    expect(isProfileOwner("octocat", "octodog")).toBe(false);
  });

  it("未ログイン・持ち主が読めないときは本人として扱わない", () => {
    expect(isProfileOwner(null, "octocat")).toBe(false);
    expect(isProfileOwner("octocat", null)).toBe(false);
    expect(isProfileOwner(null, null)).toBe(false);
  });
});
