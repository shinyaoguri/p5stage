/** Beta の同じ画面への案内 (#1604)。 */

import { describe, expect, it } from "vitest";

import { betaUrl } from "../src/lib/release/beta-url";

const PAGE = "https://p5stage.org/stages/abc?from=x";

describe("betaUrl", () => {
  it("開放するまでは案内しない", () => {
    expect(betaUrl(PAGE, "", false)).toBeNull();
  });

  it("開放したら、言語も保って同じ画面へ案内する", () => {
    expect(betaUrl(PAGE, "", true)).toBe(
      "https://beta.p5stage.org/stages/abc?from=x"
    );
    expect(betaUrl(PAGE, "/ja", true)).toBe(
      "https://beta.p5stage.org/ja/stages/abc?from=x"
    );
  });

  it("既に Beta にいれば案内しない", () => {
    expect(betaUrl("https://beta.p5stage.org/stages", "", true)).toBeNull();
  });
});
