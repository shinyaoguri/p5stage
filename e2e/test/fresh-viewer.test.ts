/**
 * 偽 GitHub の使い捨ての利用者 (`e2e/fake-github/viewer.ts` — #290)。
 *
 * 偽 GitHub は利用者を覚えておかず、login とトークンの形だけから同じ人を引き直す。
 * 引き直しがずれると、ログインした人と Gist の持ち主が別人になり、E2E が本物とは
 * 違う理由で落ちる。固定の利用者・種の作者と ID が重なると、使い捨てのはずの人が
 * 既存の人 (同意済み) として扱われる。
 */

import { describe, expect, it } from "vitest";

import {
  FAKE_AUTHOR,
  FAKE_SECOND_VIEWER,
  FAKE_VIEWER,
  FRESH_LOGIN_PREFIX,
  freshViewerByLogin,
  freshViewerByToken,
} from "../fake-github/viewer";

describe("使い捨ての利用者", () => {
  it("login とトークンのどちらから引いても同じ人になる", () => {
    const byLogin = freshViewerByLogin(`${FRESH_LOGIN_PREFIX}abc123XYZ`);
    expect(byLogin).not.toBeNull();
    expect(byLogin?.login).toBe("e2e-fresh-abc123XYZ");
    expect(freshViewerByToken(byLogin?.token ?? "")).toEqual(byLogin);
    // 同じ login なら毎回同じ ID (サーバが立ち上がり直しても変わらない)。
    expect(freshViewerByLogin("e2e-fresh-abc123XYZ")?.id).toBe(byLogin?.id);
  });

  it("違う login は違う ID になり、固定の利用者・種の作者と重ならない", () => {
    const ids = new Set<number>();
    for (let index = 0; index < 200; index += 1) {
      const viewer = freshViewerByLogin(`e2e-fresh-${index.toString(36)}x`);
      expect(viewer).not.toBeNull();
      ids.add(viewer?.id ?? 0);
    }
    expect(ids.size).toBe(200);
    for (const fixed of [
      FAKE_VIEWER.id,
      FAKE_SECOND_VIEWER.id,
      FAKE_AUTHOR.id,
    ]) {
      expect(ids.has(fixed)).toBe(false);
    }
    for (const id of ids) {
      expect(id).toBeGreaterThanOrEqual(1_000_000_000);
      expect(id).toBeLessThan(2_000_000_000);
    }
  });

  it("形の違う login とトークンは引かない (偽 GitHub は 400 / 401 にする)", () => {
    for (const login of [
      FAKE_VIEWER.login,
      FAKE_SECOND_VIEWER.login,
      "e2e-fresh-",
      "e2e-fresh-has space",
      "e2e-fresh-semi;colon",
      "fresh-abc",
    ]) {
      expect(freshViewerByLogin(login), login).toBeNull();
    }
    for (const token of [
      "gho_e2e_access_token",
      "gho_e2e_fresh_",
      "gho_e2e_fresh_a-b",
    ]) {
      expect(freshViewerByToken(token), token).toBeNull();
    }
  });
});
