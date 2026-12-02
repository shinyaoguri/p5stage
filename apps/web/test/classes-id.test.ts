import { describe, expect, it } from "vitest";

import {
  CLASS_ID_LENGTH,
  INVITE_TOKEN_LENGTH,
  generateClassId,
  generateInviteToken,
  isClassId,
  isInviteToken,
} from "../src/lib/classes/id";

describe("クラスの ID と招待の鍵", () => {
  it("生成した値は URL に置ける形で、自分の検査を通る", () => {
    const id = generateClassId();
    const token = generateInviteToken();
    expect(id).toHaveLength(CLASS_ID_LENGTH);
    expect(token).toHaveLength(INVITE_TOKEN_LENGTH);
    expect(isClassId(id)).toBe(true);
    expect(isInviteToken(token)).toBe(true);
  });

  it("毎回違う値になる", () => {
    const tokens = new Set(
      Array.from({ length: 100 }, () => generateInviteToken())
    );
    expect(tokens.size).toBe(100);
  });

  it("長さ違い・URL で意味を持つ文字は弾く", () => {
    expect(isClassId("a".repeat(CLASS_ID_LENGTH - 1))).toBe(false);
    expect(isClassId("a".repeat(CLASS_ID_LENGTH + 1))).toBe(false);
    expect(isClassId(`${"a".repeat(CLASS_ID_LENGTH - 1)}/`)).toBe(false);
    expect(isInviteToken("a".repeat(CLASS_ID_LENGTH))).toBe(false);
    expect(isInviteToken(`${"a".repeat(INVITE_TOKEN_LENGTH - 1)}+`)).toBe(
      false
    );
  });
});
