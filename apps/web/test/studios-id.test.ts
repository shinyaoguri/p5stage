import { describe, expect, it } from "vitest";

import {
  STUDIO_ID_LENGTH,
  INVITE_TOKEN_LENGTH,
  generateStudioId,
  generateInviteToken,
  isStudioId,
  isInviteToken,
} from "../src/lib/studios/id";

describe("スタジオの ID と招待の鍵", () => {
  it("生成した値は URL に置ける形で、自分の検査を通る", () => {
    const id = generateStudioId();
    const token = generateInviteToken();
    expect(id).toHaveLength(STUDIO_ID_LENGTH);
    expect(token).toHaveLength(INVITE_TOKEN_LENGTH);
    expect(isStudioId(id)).toBe(true);
    expect(isInviteToken(token)).toBe(true);
  });

  it("毎回違う値になる", () => {
    const tokens = new Set(
      Array.from({ length: 100 }, () => generateInviteToken())
    );
    expect(tokens.size).toBe(100);
  });

  it("長さ違い・URL で意味を持つ文字は弾く", () => {
    expect(isStudioId("a".repeat(STUDIO_ID_LENGTH - 1))).toBe(false);
    expect(isStudioId("a".repeat(STUDIO_ID_LENGTH + 1))).toBe(false);
    expect(isStudioId(`${"a".repeat(STUDIO_ID_LENGTH - 1)}/`)).toBe(false);
    expect(isInviteToken("a".repeat(STUDIO_ID_LENGTH))).toBe(false);
    expect(isInviteToken(`${"a".repeat(INVITE_TOKEN_LENGTH - 1)}+`)).toBe(
      false
    );
  });
});
