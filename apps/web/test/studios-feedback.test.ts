/**
 * スタジオに出した行への感想の純ロジック (#535 / ADR 0120)。
 *
 * 約束は 4 つ。
 *
 * - **本文はテキストで 1〜1,000 文字** (前後の空白を落とし、改行は `\n` にそろえる)
 * - **読めるのは、その行をページで見られる所属者だけ。** 外に開いたスタジオの非所属者・準備中の
 *   コレクションのメンバー・主催だけのコレクションのほかの人の行は読めない
 * - **受付を閉じたスタジオは読めるが書けない**
 * - **消せるのは主催と書いた本人、通報できるのは書いた本人以外。処分中は本人にだけ見せる**
 */

import { describe, expect, it } from "vitest";

import {
  canDeleteFeedback,
  canReportFeedback,
  FEEDBACK_MAX_LENGTH,
  feedbackAccess,
  feedbackButtonLabel,
  isFeedbackShown,
  parseFeedbackInput,
  type FeedbackScope,
} from "../src/lib/studios/feedback";

const HOST = 1;
const MEMBER = 2;
const AUTHOR = 3;

/** 公開作品の、メンバーが出した行。見ている人は既定でメンバー。 */
function scope(overrides: Partial<FeedbackScope> = {}): FeedbackScope {
  return {
    role: "member",
    viewerId: MEMBER,
    archivedAt: null,
    collectionDraft: false,
    hostsOnly: false,
    entry: {
      kind: "entry",
      addedBy: AUTHOR,
      exposed: false,
      sketchVisibility: "public",
    },
    ...overrides,
  };
}

describe("parseFeedbackInput", () => {
  it("前後の空白を落とし、改行を \\n にそろえる", () => {
    expect(parseFeedbackInput({ body: "  良い\r\n動き\rです \n" })).toEqual({
      ok: true,
      body: "良い\n動き\nです",
    });
  });

  it("空・空白だけは断る", () => {
    expect(parseFeedbackInput({ body: " \n\t " })).toEqual({
      ok: false,
      message: "感想を書いてください",
    });
  });

  it("上限ちょうどは通し、1 文字でも越えたら断る (コードポイントで数える)", () => {
    // サロゲートペアの絵文字も 1 文字と数える (表の CHECK の length() と同じ)。
    const exact = "😀".repeat(FEEDBACK_MAX_LENGTH);
    expect(parseFeedbackInput({ body: exact })).toEqual({
      ok: true,
      body: exact,
    });
    expect(parseFeedbackInput({ body: `${exact}a` })).toMatchObject({
      ok: false,
    });
  });

  it("形の違う本文は断る", () => {
    expect(parseFeedbackInput(null)).toMatchObject({ ok: false });
    expect(parseFeedbackInput({ body: 1 })).toMatchObject({ ok: false });
    expect(parseFeedbackInput("感想")).toMatchObject({ ok: false });
  });
});

describe("feedbackAccess", () => {
  it("所属者は読み書きできる", () => {
    expect(feedbackAccess(scope())).toEqual({ read: true, write: true });
    expect(feedbackAccess(scope({ role: "host", viewerId: HOST }))).toEqual({
      read: true,
      write: true,
    });
  });

  it("非所属者は、行が見える外に開いたスタジオでも読めない", () => {
    // 公開作品の行は非所属者にも見える (isEntryVisible) が、感想は所属者の間だけ。
    expect(feedbackAccess(scope({ role: null, viewerId: 99 }))).toEqual({
      read: false,
      write: false,
    });
  });

  it("準備中のコレクションは主催だけ", () => {
    expect(feedbackAccess(scope({ collectionDraft: true }))).toEqual({
      read: false,
      write: false,
    });
    expect(
      feedbackAccess(
        scope({ collectionDraft: true, role: "host", viewerId: HOST })
      ).read
    ).toBe(true);
  });

  it("主催だけのコレクションでは、メンバーの行を主催と出した本人だけが読める", () => {
    expect(feedbackAccess(scope({ hostsOnly: true })).read).toBe(false);
    expect(
      feedbackAccess(scope({ hostsOnly: true, viewerId: AUTHOR })).read
    ).toBe(true);
    expect(
      feedbackAccess(scope({ hostsOnly: true, role: "host", viewerId: HOST }))
        .read
    ).toBe(true);
  });

  it("受付を閉じたスタジオは読めるが書けない", () => {
    expect(feedbackAccess(scope({ archivedAt: 1 }))).toEqual({
      read: true,
      write: false,
    });
  });
});

describe("消す・通報する", () => {
  const readable = { read: true, write: true };
  const archived = { read: true, write: false };
  const none = { read: false, write: false };

  it("主催は誰の感想でも、ほかの人は自分の感想だけ消せる", () => {
    expect(canDeleteFeedback(readable, "host", HOST, AUTHOR)).toBe(true);
    expect(canDeleteFeedback(readable, "member", AUTHOR, AUTHOR)).toBe(true);
    expect(canDeleteFeedback(readable, "member", MEMBER, AUTHOR)).toBe(false);
  });

  it("閉じたスタジオでも消せる。読めなければ消せない", () => {
    expect(canDeleteFeedback(archived, "host", HOST, AUTHOR)).toBe(true);
    expect(canDeleteFeedback(none, "host", HOST, AUTHOR)).toBe(false);
  });

  it("通報できるのは読める人のうち書いた本人以外 (主催も)", () => {
    expect(canReportFeedback(readable, MEMBER, AUTHOR)).toBe(true);
    expect(canReportFeedback(readable, HOST, AUTHOR)).toBe(true);
    expect(canReportFeedback(readable, AUTHOR, AUTHOR)).toBe(false);
    expect(canReportFeedback(none, MEMBER, AUTHOR)).toBe(false);
  });

  it("処分中の感想は書いた本人にだけ見せる", () => {
    expect(isFeedbackShown(false, MEMBER, AUTHOR)).toBe(true);
    expect(isFeedbackShown(true, MEMBER, AUTHOR)).toBe(false);
    expect(isFeedbackShown(true, AUTHOR, AUTHOR)).toBe(true);
  });
});

describe("feedbackButtonLabel", () => {
  it("件数を添え、0 件は書くことを促す", () => {
    expect(feedbackButtonLabel(0, "ja")).toBe("感想を書く");
    expect(feedbackButtonLabel(3, "ja")).toBe("感想 3");
  });
});
