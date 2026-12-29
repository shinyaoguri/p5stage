/**
 * 通報の純ロジック (#451 / #529 / #535 / ADR 0085・0120): 本文の読み取り・受けるかの判断・処分の値。
 */

import { describe, expect, it } from "vitest";

import {
  isModerationAction,
  isModerationHold,
  isReportTarget,
  moderationActionLabels,
  moderationHoldFor,
  moderationHoldLabel,
  moderationHoldNote,
  parseReportInput,
  planFeedbackReport,
  planReport,
  planStudioReport,
  REPORT_NOTE_MAX_LENGTH,
  REPORT_REASONS,
  reportReasonLabel,
  reportTargetLabel,
  studioRestrictedNote,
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
    const values = REPORT_REASONS.map((reason) => `'${reason}'`).join(", ");
    expect(sql).toContain(`reason IN (${values})`);
    expect(reportReasonLabel("rights", "ja")).toBe("権利の侵害");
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
    const note = moderationHoldNote("ja");
    expect(note).toContain("一覧から外しています");
    for (const reason of REPORT_REASONS) {
      expect(note).not.toContain(reportReasonLabel(reason, "ja"));
    }
    expect(note).not.toMatch(/\d/);
  });
});

describe("planStudioReport (#529)", () => {
  it("ページを見られる主催でない人の通報は受ける", () => {
    expect(planStudioReport({ viewable: true, host: false })).toEqual({
      kind: "accept",
    });
  });

  it("無い・削除した・見られないスタジオは同じ 404 (存在を確かめさせない)", () => {
    for (const subject of [null, { viewable: false, host: false }]) {
      expect(planStudioReport(subject)).toMatchObject({
        kind: "reject",
        status: 404,
        code: "not_found",
      });
    }
  });

  it("主催 (共同主催を含む) は自分のスタジオを通報できない", () => {
    expect(planStudioReport({ viewable: true, host: true })).toMatchObject({
      kind: "reject",
      status: 422,
      code: "own_studio",
    });
  });
});

describe("スタジオの処分の表示 (#529)", () => {
  it("所属者への帯に理由・数を出さない", () => {
    const note = studioRestrictedNote("ja");
    expect(note).toContain("運営により制限中");
    for (const reason of REPORT_REASONS) {
      expect(note).not.toContain(reportReasonLabel(reason, "ja"));
    }
    expect(note).not.toMatch(/\d/);
  });

  it("管理画面の言葉は種類で変わり、作品の言葉は今のまま", () => {
    expect(moderationHoldLabel("hidden")).toBe("一覧から外している");
    expect(moderationHoldLabel(null)).toBe("外していない");
    expect(moderationHoldLabel("hidden", "studio")).toBe("制限している");
    expect(moderationHoldLabel(null, "studio")).toBe("制限していない");
    expect(moderationHoldLabel("pending", "studio")).toBe(
      "仮に外している (判断待ち)"
    );
    expect(moderationActionLabels("sketch").hide).toBe("一覧から外す");
    expect(moderationActionLabels("studio")).toEqual({
      hide: "制限する",
      dismiss: "問題なしとして戻す",
      restore: "制限を解く",
    });
    expect(reportTargetLabel("studio")).toBe("スタジオ");
  });

  it("種類として読める値は sketch・studio・feedback・collection だけ", () => {
    expect(isReportTarget("sketch")).toBe(true);
    expect(isReportTarget("studio")).toBe(true);
    expect(isReportTarget("feedback")).toBe(true);
    expect(isReportTarget("collection")).toBe(true);
    expect(isReportTarget("comment")).toBe(false);
  });
});

describe("planFeedbackReport (#535 / ADR 0120)", () => {
  it("読める感想で書いた本人でなければ受ける", () => {
    expect(planFeedbackReport({ own: false })).toEqual({ kind: "accept" });
  });

  it("読めない・無い感想は 404 (存在を確かめさせない)", () => {
    expect(planFeedbackReport(null)).toMatchObject({
      kind: "reject",
      status: 404,
      code: "not_found",
    });
  });

  it("自分の感想は通報できない", () => {
    expect(planFeedbackReport({ own: true })).toMatchObject({
      kind: "reject",
      status: 422,
      code: "own_feedback",
    });
  });

  it("管理画面の言葉は「非表示」で揃える", () => {
    expect(reportTargetLabel("feedback")).toBe("感想");
    expect(moderationHoldLabel("pending", "feedback")).toBe(
      "仮に非表示 (判断待ち)"
    );
    expect(moderationHoldLabel("hidden", "feedback")).toBe("非表示にしている");
    expect(moderationHoldLabel(null, "feedback")).toBe("表示している");
    expect(moderationActionLabels("feedback")).toEqual({
      hide: "非表示にする",
      dismiss: "問題なしとして戻す",
      restore: "表示に戻す",
    });
  });
});
