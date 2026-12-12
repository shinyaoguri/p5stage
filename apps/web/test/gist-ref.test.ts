/**
 * Gist の ID の形の足切り。外から来た値を GitHub や R2 のキーに使う前の関門。
 */

import { describe, expect, it } from "vitest";

import { isGistId } from "../src/lib/sketches/gist-ref";

describe("isGistId", () => {
  it("今の 32 桁と古い 20 桁の 16 進を受ける", () => {
    expect(isGistId("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isGistId("0123456789abcdef0123")).toBe(true);
    expect(isGistId("0123456789ABCDEF0123")).toBe(true);
  });

  it("短すぎる・長すぎる・16 進以外・URL は受けない", () => {
    expect(isGistId("")).toBe(false);
    expect(isGistId("0123456789abcde")).toBe(false);
    expect(isGistId("0".repeat(65))).toBe(false);
    expect(isGistId("zzzzzzzzzzzzzzzzzzzz")).toBe(false);
    expect(isGistId("https://gist.github.com/0123456789abcdef0123")).toBe(
      false
    );
  });
});
