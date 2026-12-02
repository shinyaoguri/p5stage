/**
 * クラスで誰が何を見られ、何をできるか (#207)。
 *
 * 約束は 3 つ: 非所属者にはクラスの中身を何も出さない / 学生に他人の作品を
 * 出させない / 準備中のコレクションを学生に見せない。
 */

import { describe, expect, it } from "vitest";

import {
  canManageClass,
  canSubmit,
  canViewClass,
  canWithdraw,
  isLate,
  visibleCollections,
} from "../src/lib/classes/access";

const TEACHER = 1;
const STUDENT = 2;
const OTHER_STUDENT = 3;

const open = { classArchivedAt: null, collectionDraft: false };
const ownWork = { ownerId: STUDENT, currentRevision: "abc" };

describe("canViewClass", () => {
  it("教員と学生は見られる", () => {
    expect(canViewClass("teacher")).toBe(true);
    expect(canViewClass("student")).toBe(true);
  });

  it("非所属者 (未ログインを含む) は見られない", () => {
    expect(canViewClass(null)).toBe(false);
  });
});

describe("canManageClass", () => {
  it("教員だけが管理できる", () => {
    expect(canManageClass("teacher")).toBe(true);
    expect(canManageClass("student")).toBe(false);
    expect(canManageClass(null)).toBe(false);
  });
});

describe("canSubmit", () => {
  it("学生は自分の作品を submission として出せる", () => {
    expect(canSubmit("student", STUDENT, open, ownWork)).toEqual({
      allowed: true,
      kind: "submission",
    });
  });

  it("学生は他人の作品を出せない", () => {
    expect(canSubmit("student", OTHER_STUDENT, open, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_owner",
    });
  });

  it("教員は学生の作品も自分の作品も example として置ける", () => {
    expect(canSubmit("teacher", TEACHER, open, ownWork)).toEqual({
      allowed: true,
      kind: "example",
    });
    expect(
      canSubmit("teacher", TEACHER, open, {
        ownerId: TEACHER,
        currentRevision: "abc",
      })
    ).toEqual({ allowed: true, kind: "example" });
  });

  it("非所属者は自分の作品でも出せない", () => {
    expect(canSubmit(null, STUDENT, open, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_member",
    });
  });

  it("閉じたクラスには教員も学生も出せない", () => {
    const archived = { ...open, classArchivedAt: 100 };
    expect(canSubmit("student", STUDENT, archived, ownWork)).toMatchObject({
      allowed: false,
      reason: "archived",
    });
    expect(canSubmit("teacher", TEACHER, archived, ownWork)).toMatchObject({
      allowed: false,
      reason: "archived",
    });
  });

  it("準備中のコレクションには学生は出せないが、教員は置ける", () => {
    const draft = { ...open, collectionDraft: true };
    expect(canSubmit("student", STUDENT, draft, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_visible",
    });
    expect(canSubmit("teacher", TEACHER, draft, ownWork)).toMatchObject({
      allowed: true,
    });
  });

  it("保存前の作品は出せない", () => {
    expect(
      canSubmit("student", STUDENT, open, {
        ownerId: STUDENT,
        currentRevision: null,
      })
    ).toMatchObject({ allowed: false, reason: "not_saved" });
  });
});

describe("canWithdraw", () => {
  it("学生は自分が出したものだけ取り下げられる", () => {
    expect(canWithdraw("student", STUDENT, null, STUDENT)).toBe(true);
    expect(canWithdraw("student", STUDENT, null, OTHER_STUDENT)).toBe(false);
  });

  it("教員は誰のものでも外せる", () => {
    expect(canWithdraw("teacher", TEACHER, null, STUDENT)).toBe(true);
  });

  it("非所属者と閉じたクラスでは外せない", () => {
    expect(canWithdraw(null, STUDENT, null, STUDENT)).toBe(false);
    expect(canWithdraw("teacher", TEACHER, 100, STUDENT)).toBe(false);
    expect(canWithdraw("student", STUDENT, 100, STUDENT)).toBe(false);
  });
});

describe("isLate", () => {
  it("締切を過ぎた提出は遅れ", () => {
    expect(isLate(1001, 1000)).toBe(true);
  });

  it("締切ちょうどは間に合った扱い", () => {
    expect(isLate(1000, 1000)).toBe(false);
  });

  it("締切前は間に合っている", () => {
    expect(isLate(999, 1000)).toBe(false);
  });

  it("締切なしは遅れようがない", () => {
    expect(isLate(Number.MAX_SAFE_INTEGER, null)).toBe(false);
  });
});

describe("visibleCollections", () => {
  const collections = [
    { id: "a", draft: false },
    { id: "b", draft: true },
    { id: "c", draft: false },
  ];

  it("教員には準備中も含めて全部、並びを保って見せる", () => {
    expect(visibleCollections("teacher", collections).map((c) => c.id)).toEqual(
      ["a", "b", "c"]
    );
  });

  it("学生には準備中を見せない", () => {
    expect(visibleCollections("student", collections).map((c) => c.id)).toEqual(
      ["a", "c"]
    );
  });

  it("非所属者には何も見せない", () => {
    expect(visibleCollections(null, collections)).toEqual([]);
  });
});
