/**
 * クラスの画面の URL (#207)。サーバとブラウザが同じ組み立てを使う。
 */

import { describe, expect, it } from "vitest";

import { generateClassId, generateInviteToken } from "../src/lib/classes/id";
import { classJoinPath, classPath } from "../src/lib/classes/paths";
import { sanitizeReturnTo } from "../src/lib/session/return-to";

describe("classPath / classJoinPath", () => {
  it("クラスページの下に招待ページを置く", () => {
    expect(classPath("abcdEFGH1234_-xy")).toBe("/c/abcdEFGH1234_-xy");
    expect(classJoinPath("abcdEFGH1234_-xy", "t".repeat(24))).toBe(
      `/c/abcdEFGH1234_-xy/join/${"t".repeat(24)}`
    );
  });

  it("招待ページはログイン後の戻り先としてそのまま通る", () => {
    // 未ログインで招待 URL を開いた人は、ログインしてからここへ戻る (#210)。
    const path = classJoinPath(generateClassId(), generateInviteToken());
    expect(sanitizeReturnTo(path)).toBe(path);
  });
});
