/**
 * スタジオで誰が何を見られ、何をできるか (#207 / #282)。
 *
 * 約束は 3 つ: 非所属者にはスタジオの中身を何も出さない / メンバーに他人の作品を
 * 出させない / 準備中のコレクションをメンバーに見せない。
 */

import { describe, expect, it } from "vitest";

import {
  canAddEntry,
  canManageStudio,
  canViewStudio,
  canWithdraw,
  isAfterDeadline,
  visibleCollections,
} from "../src/lib/studios/access";

const HOST = 1;
const MEMBER = 2;
const OTHER_MEMBER = 3;

const open = { studioArchivedAt: null, collectionDraft: false };
const ownWork = { ownerId: MEMBER, currentRevision: "abc" };

describe("canViewStudio", () => {
  it("主催とメンバーは見られる", () => {
    expect(canViewStudio("host")).toBe(true);
    expect(canViewStudio("member")).toBe(true);
  });

  it("非所属者 (未ログインを含む) は見られない", () => {
    expect(canViewStudio(null)).toBe(false);
  });
});

describe("canManageStudio", () => {
  it("主催だけが管理できる", () => {
    expect(canManageStudio("host")).toBe(true);
    expect(canManageStudio("member")).toBe(false);
    expect(canManageStudio(null)).toBe(false);
  });
});

describe("canAddEntry", () => {
  it("メンバーは自分の作品を entry として出せる", () => {
    expect(canAddEntry("member", MEMBER, open, ownWork)).toEqual({
      allowed: true,
      kind: "entry",
    });
  });

  it("メンバーは他人の作品を出せない", () => {
    expect(canAddEntry("member", OTHER_MEMBER, open, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_owner",
    });
  });

  it("主催はメンバーの作品も自分の作品も pick として置ける", () => {
    expect(canAddEntry("host", HOST, open, ownWork)).toEqual({
      allowed: true,
      kind: "pick",
    });
    expect(
      canAddEntry("host", HOST, open, {
        ownerId: HOST,
        currentRevision: "abc",
      })
    ).toEqual({ allowed: true, kind: "pick" });
  });

  it("非所属者は自分の作品でも出せない", () => {
    expect(canAddEntry(null, MEMBER, open, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_member",
    });
  });

  it("受付を閉じたスタジオには主催もメンバーも出せない", () => {
    const archived = { ...open, studioArchivedAt: 100 };
    expect(canAddEntry("member", MEMBER, archived, ownWork)).toMatchObject({
      allowed: false,
      reason: "archived",
    });
    expect(canAddEntry("host", HOST, archived, ownWork)).toMatchObject({
      allowed: false,
      reason: "archived",
    });
  });

  it("準備中のコレクションにはメンバーは出せないが、主催は置ける", () => {
    const draft = { ...open, collectionDraft: true };
    expect(canAddEntry("member", MEMBER, draft, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_visible",
    });
    expect(canAddEntry("host", HOST, draft, ownWork)).toMatchObject({
      allowed: true,
    });
  });

  it("保存前の作品は出せない", () => {
    expect(
      canAddEntry("member", MEMBER, open, {
        ownerId: MEMBER,
        currentRevision: null,
      })
    ).toMatchObject({ allowed: false, reason: "not_saved" });
  });
});

describe("canWithdraw", () => {
  it("メンバーは自分が出したものだけ取り下げられる", () => {
    expect(canWithdraw("member", MEMBER, null, MEMBER)).toBe(true);
    expect(canWithdraw("member", MEMBER, null, OTHER_MEMBER)).toBe(false);
  });

  it("主催は誰のものでも外せる", () => {
    expect(canWithdraw("host", HOST, null, MEMBER)).toBe(true);
  });

  it("非所属者と受付を閉じたスタジオでは外せない", () => {
    expect(canWithdraw(null, MEMBER, null, MEMBER)).toBe(false);
    expect(canWithdraw("host", HOST, 100, MEMBER)).toBe(false);
    expect(canWithdraw("member", MEMBER, 100, MEMBER)).toBe(false);
  });
});

describe("isAfterDeadline", () => {
  it("締切を過ぎて出した作品は締切後", () => {
    expect(isAfterDeadline(1001, 1000)).toBe(true);
  });

  it("締切ちょうどは間に合った扱い", () => {
    expect(isAfterDeadline(1000, 1000)).toBe(false);
  });

  it("締切前は間に合っている", () => {
    expect(isAfterDeadline(999, 1000)).toBe(false);
  });

  it("締切なしは締切後になりようがない", () => {
    expect(isAfterDeadline(Number.MAX_SAFE_INTEGER, null)).toBe(false);
  });
});

describe("visibleCollections", () => {
  const collections = [
    { id: "a", draft: false },
    { id: "b", draft: true },
    { id: "c", draft: false },
  ];

  it("主催には準備中も含めて全部、並びを保って見せる", () => {
    expect(visibleCollections("host", collections).map((c) => c.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("メンバーには準備中を見せない", () => {
    expect(visibleCollections("member", collections).map((c) => c.id)).toEqual([
      "a",
      "c",
    ]);
  });

  it("非所属者には何も見せない", () => {
    expect(visibleCollections(null, collections)).toEqual([]);
  });
});
