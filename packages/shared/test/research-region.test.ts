import { describe, expect, it } from "vitest";

import { isResearchRegion } from "../src";

describe("研究用の記録を集めてよい接続元 (ADR 0815 決定 1)", () => {
  it.each(["JP", "US", "KR", "GB", "CH"])("%s からは集める", (country) => {
    expect(isResearchRegion({ country })).toBe(true);
  });

  it.each(["DE", "FR", "GR", "IS", "LI", "NO", "RE"])(
    "EU・EEA の %s からは集めない",
    (country) => {
      expect(isResearchRegion({ country })).toBe(false);
    }
  );

  it("一覧に無くても、Cloudflare が EU と言えば集めない", () => {
    expect(isResearchRegion({ country: "ZZ", isEUCountry: "1" })).toBe(false);
  });

  it.each([
    undefined,
    {},
    { country: null },
    { country: "XX" },
    { country: "T1" },
    { country: "jp" },
  ])("国の分からない接続 (%j) からは集めない", (signals) => {
    expect(isResearchRegion(signals)).toBe(false);
  });
});
