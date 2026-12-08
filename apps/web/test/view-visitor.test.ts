/**
 * 同じ人の重複を見分けるハッシュ (#201 / ADR 0033 の決定 4)。
 *
 * 約束は 2 つ — **同じ日・同じ作品・同じ相手なら同じ値**になること (これで重複を
 * まとめる) と、日・作品・鍵のどれかが違えば別の値になること (日や作品をまたいで
 * 辿れない・鍵なしでは元に戻せない)。
 */

import { describe, expect, it } from "vitest";

import { visitorHash } from "../src/lib/sketches/view-visitor";

const SECRET = "test-secret";
const input = {
  day: "2026-12-04",
  sketchId: "E2EPublicSketch0",
  ip: "203.0.113.7",
  userAgent: "Mozilla/5.0 Chrome/141.0.0.0",
};

describe("visitorHash", () => {
  it("同じ材料なら同じ値になる", async () => {
    expect(await visitorHash(SECRET, input)).toBe(
      await visitorHash(SECRET, { ...input })
    );
  });

  it("16 進 32 桁で、材料 (IP・User-Agent) をそのまま含まない", async () => {
    const hash = await visitorHash(SECRET, input);
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(hash).not.toContain("203");
  });

  it("日が変われば別の値になる (日をまたいで辿れない)", async () => {
    expect(await visitorHash(SECRET, { ...input, day: "2026-12-05" })).not.toBe(
      await visitorHash(SECRET, input)
    );
  });

  it("作品が違えば別の値になる (作品をまたいで辿れない)", async () => {
    expect(
      await visitorHash(SECRET, { ...input, sketchId: "E2EUnlistedSkt01" })
    ).not.toBe(await visitorHash(SECRET, input));
  });

  it("IP か User-Agent が違えば別の値になる", async () => {
    const base = await visitorHash(SECRET, input);
    expect(await visitorHash(SECRET, { ...input, ip: "203.0.113.8" })).not.toBe(
      base
    );
    expect(
      await visitorHash(SECRET, { ...input, userAgent: "Mozilla/5.0 Firefox" })
    ).not.toBe(base);
  });

  it("鍵が違えば別の値になる (鍵なしで総当たりできない)", async () => {
    expect(await visitorHash("another-secret", input)).not.toBe(
      await visitorHash(SECRET, input)
    );
  });

  it("材料の境界をまたいでも混ざらない", async () => {
    // 連結の区切りが無いと、この 2 つは同じ文字列になる。
    expect(
      await visitorHash(SECRET, { ...input, ip: "1.2.3.4", userAgent: "5" })
    ).not.toBe(
      await visitorHash(SECRET, { ...input, ip: "1.2.3.45", userAgent: "" })
    );
  });

  it("IP が分からなくても値は作れる", async () => {
    expect(await visitorHash(SECRET, { ...input, ip: "" })).toMatch(
      /^[0-9a-f]{32}$/
    );
  });
});
