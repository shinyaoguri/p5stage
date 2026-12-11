import { describe, expect, it } from "vitest";

import { isImeComposing } from "../src/scripts/editor/ime";

describe("isImeComposing", () => {
  it("isComposing が立っていれば変換中", () => {
    expect(isImeComposing({ isComposing: true, keyCode: 13 })).toBe(true);
  });

  it("isComposing が立たないブラウザでも keyCode 229 で変換中とみなす", () => {
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true);
  });

  it("どちらも無ければ変換中ではない", () => {
    expect(isImeComposing({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});
