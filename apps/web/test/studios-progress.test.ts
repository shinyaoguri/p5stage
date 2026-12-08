/**
 * コレクションの進み具合の時系列 (#275 / ADR 0057)。
 */

import { describe, expect, it } from "vitest";

import {
  PROGRESS_REVISION_LIMIT,
  progressTimeline,
} from "../src/lib/studios/progress";

const rev = (revision: string, createdAt: number) => ({ revision, createdAt });

// 台帳は新しい順で来る (listRevisions)。
const ledger = [rev("c", 300), rev("b", 200), rev("a", 100)];

describe("時系列", () => {
  it("古い順に並べ、直前の版を添える", () => {
    const timeline = progressTimeline(
      ledger,
      { addedRevision: "b", addedAt: 250 },
      null
    );
    expect(
      timeline.revisions.map((row) => [row.revision, row.previous])
    ).toEqual([
      ["a", null],
      ["b", "a"],
      ["c", "b"],
    ]);
    expect(timeline.latest).toBe("c");
    expect(timeline.truncated).toBe(false);
  });

  it("出した版と、出した後の保存に目印を付ける", () => {
    const timeline = progressTimeline(
      ledger,
      { addedRevision: "b", addedAt: 250 },
      null
    );
    expect(
      timeline.revisions.map((row) => [
        row.revision,
        row.submitted,
        row.afterSubmit,
      ])
    ).toEqual([
      ["a", false, false],
      ["b", true, false],
      ["c", false, true],
    ]);
    expect(timeline.submittedShown).toBe(true);
  });

  it("出した時刻ちょうどの版は、出した後の保存ではない", () => {
    const timeline = progressTimeline(
      ledger,
      { addedRevision: "c", addedAt: 300 },
      null
    );
    expect(timeline.revisions.some((row) => row.afterSubmit)).toBe(false);
  });

  it("版が無ければ空", () => {
    expect(
      progressTimeline([], { addedRevision: "a", addedAt: 1 }, 100)
    ).toEqual({
      revisions: [],
      deadlineIndex: 0,
      truncated: false,
      latest: null,
      submittedShown: false,
    });
  });
});

describe("締切", () => {
  const entry = { addedRevision: "b", addedAt: 250 };

  it("締切をまたいだ位置に線を引く", () => {
    const timeline = progressTimeline(ledger, entry, 250);
    expect(timeline.revisions.map((row) => row.afterDeadline)).toEqual([
      false,
      false,
      true,
    ]);
    expect(timeline.deadlineIndex).toBe(2);
  });

  it("締切ちょうどの版は間に合った扱い", () => {
    const timeline = progressTimeline(ledger, entry, 200);
    expect(timeline.revisions[1]?.afterDeadline).toBe(false);
    expect(timeline.deadlineIndex).toBe(2);
  });

  it("すべて間に合っていれば線は末尾、すべて遅れていれば先頭", () => {
    expect(progressTimeline(ledger, entry, 1_000).deadlineIndex).toBe(3);
    expect(progressTimeline(ledger, entry, 50).deadlineIndex).toBe(0);
  });

  it("締切が無ければ線を引かない", () => {
    const timeline = progressTimeline(ledger, entry, null);
    expect(timeline.deadlineIndex).toBeNull();
    expect(timeline.revisions.some((row) => row.afterDeadline)).toBe(false);
  });
});

describe("並べる範囲", () => {
  it("既定では新しい方から 30 個", () => {
    expect(PROGRESS_REVISION_LIMIT).toBe(30);
  });

  it("新しい方から limit 個を並べ、いちばん古い行にも直前の版を添える", () => {
    const many = Array.from({ length: 5 }, (_, i) => rev(`r${i}`, i * 10));
    const timeline = progressTimeline(
      many,
      { addedRevision: "r0", addedAt: 0 },
      null,
      3
    );
    expect(timeline.revisions.map((row) => row.revision)).toEqual([
      "r2",
      "r3",
      "r4",
    ]);
    expect(timeline.revisions[0]?.previous).toBe("r1");
    expect(timeline.truncated).toBe(true);
    // 出した版 r0 は範囲より古い。
    expect(timeline.submittedShown).toBe(false);
  });
});
