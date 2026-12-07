/**
 * コレクションの雛形 (#276 / ADR 0060)。
 */

import { describe, expect, it } from "vitest";

import {
  canStartFromTemplate,
  templateRejection,
} from "../src/lib/studios/template";

const saved = {
  gistId: "gist-1",
  currentRevision: "rev-1",
  gistDeletedAt: null,
};

describe("templateRejection", () => {
  it("保存済みで凍結していない作品は雛形にできる", () => {
    expect(templateRejection(saved)).toBeNull();
  });

  it("無い (削除した) 作品は断る", () => {
    expect(templateRejection(null)).toBe("not_found");
  });

  it("保存前の作品は断る (Gist も版も要る)", () => {
    expect(templateRejection({ ...saved, gistId: null })).toBe("not_saved");
    expect(templateRejection({ ...saved, currentRevision: null })).toBe(
      "not_saved"
    );
  });

  it("凍結した作品は断る", () => {
    expect(templateRejection({ ...saved, gistDeletedAt: 1 })).toBe("frozen");
  });
});

describe("canStartFromTemplate", () => {
  const active = { deleted: false, frozen: false };

  it("所属者 (主催とメンバー) にだけ出す", () => {
    expect(canStartFromTemplate("host", active)).toBe(true);
    expect(canStartFromTemplate("member", active)).toBe(true);
    expect(canStartFromTemplate(null, active)).toBe(false);
  });

  it("雛形が削除・凍結されていれば出さない", () => {
    expect(canStartFromTemplate("member", { ...active, deleted: true })).toBe(
      false
    );
    expect(canStartFromTemplate("member", { ...active, frozen: true })).toBe(
      false
    );
  });
});
