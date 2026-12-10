/**
 * 通報の純ロジック (#451 / ADR 0085): 本文の読み取り・受けるかの判断・処分の値。
 */

import { describe, expect, it } from "vitest";

import {
  isModerationAction,
  isModerationHold,
  moderationHoldFor,
  moderationHoldNote,
  parseReportInput,
  planReport,
  REPORT_NOTE_MAX_LENGTH,
  REPORT_REASONS,
  reportReasonLabel,
} from "../src/lib/moderation/report";

describe("parseReportInput", () => {
  it("理由と言葉を読み、言葉の前後の空白を落とす", () => {
    expect(
      parseReportInput({ reason: "phishing", note: "  偽の画面 " })
    ).toEqual({ ok: true, input: { reason: "phishing", note: "偽の画面" } });
  });

  it("言葉は任意 (無い・空・空白だけなら null)", () => {
    for (const note of [undefined, null, "", "   "]) {
      expect(parseReportInput({ reason: "spam", note })).toEqual({
        ok: true,
        input: { reason: "spam", note: null },
      });
    }
  });

  it("決まった理由のほかは断る", () => {
    for (const body of [
      {},
      { reason: "boring" },
      { reason: 1 },
      null,
      "spam",
    ]) {
      expect(parseReportInput(body).ok).toBe(false);
    }
  });

  it("言葉は上限まで (コードポイントで数える)", () => {
    const max = "🎨".repeat(REPORT_NOTE_MAX_LENGTH);
    expect(parseReportInput({ reason: "other", note: max }).ok).toBe(true);
    expect(parseReportInput({ reason: "other", note: `${max}a` }).ok).toBe(
      false
    );
    expect(parseReportInput({ reason: "other", note: 3 }).ok).toBe(false);
  });

  it("理由の値はマイグレーションの CHECK と揃っている", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(
      new URL("../migrations/0038_reports.sql", import.meta.url),
      "utf8"
    );
    const values = REPORT_REASONS.map((reason) => `'${reason.value}'`).join(
      ", "
    );
    expect(sql).toContain(`reason IN (${values})`);
    expect(reportReasonLabel("rights")).toBe("権利の侵害");
  });
});

describe("planReport", () => {
  it("削除した作品は「無い」", () => {
    expect(planReport(null, 2)).toMatchObject({ kind: "reject", status: 404 });
  });

  it("自分の作品は断る", () => {
    expect(planReport({ ownerId: 2 }, 2)).toMatchObject({
      kind: "reject",
      status: 422,
      code: "own_sketch",
    });
  });

  it("他人の作品は受ける", () => {
    expect(planReport({ ownerId: 1 }, 2)).toEqual({ kind: "accept" });
  });
});

describe("処分", () => {
  it("外すと hidden、戻すと NULL", () => {
    expect(moderationHoldFor("hide")).toBe("hidden");
    expect(moderationHoldFor("restore")).toBeNull();
    expect(isModerationAction("hide")).toBe(true);
    expect(isModerationAction("delete")).toBe(false);
  });

  it("読める値は pending と hidden だけ", () => {
    expect(isModerationHold("pending")).toBe(true);
    expect(isModerationHold("hidden")).toBe(true);
    expect(isModerationHold("template")).toBe(false);
    expect(isModerationHold(null)).toBe(false);
  });

  it("作者への知らせに理由・数を出さない", () => {
    const note = moderationHoldNote();
    expect(note).toContain("一覧から外しています");
    for (const reason of REPORT_REASONS) {
      expect(note).not.toContain(reason.label);
    }
    expect(note).not.toMatch(/\d/);
  });
});
