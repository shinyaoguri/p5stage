/**
 * エディタから出すときの出し先の候補 (#277 / ADR 0059)。出しているか・出し直せるかの
 * 判定と、スタジオごとの並べ方。
 */

import { describe, expect, it } from "vitest";

import {
  groupSubmitTargets,
  submitAction,
  submitActionLabel,
  submitKind,
  submitStateNote,
  submitTargetState,
  type SubmitTargetRow,
} from "../src/lib/studios/submit-target";

const NOW = 1_800_000_000_000;

function row(overrides: Partial<SubmitTargetRow>): SubmitTargetRow {
  return {
    studioId: "studio-a",
    studioTitle: "A",
    studioVisibility: "members",
    studioLicense: null,
    studioGistClone: false,
    role: "member",
    joinedAt: 1,
    collectionId: "col-1",
    collectionTitle: "第 1 回",
    position: 0,
    deadlineAt: null,
    draft: false,
    hostsOnly: false,
    existing: null,
    ...overrides,
  };
}

describe("submitTargetState", () => {
  it("出していなければ none", () => {
    expect(submitTargetState("member", null, "rev2")).toBe("none");
  });

  it("出した版が今の版なら submitted、より新しい保存があれば stale", () => {
    const existing = {
      kind: "entry" as const,
      addedRevision: "rev1",
      addedAt: 5,
    };
    expect(submitTargetState("member", existing, "rev1")).toBe("submitted");
    expect(submitTargetState("member", existing, "rev2")).toBe("stale");
  });

  it("別の種類で置かれていれば conflict (版を比べるより先)", () => {
    const pick = { kind: "pick" as const, addedRevision: "rev1", addedAt: 5 };
    expect(submitTargetState("member", pick, "rev2")).toBe("conflict");
    expect(submitTargetState("member", pick, "rev1")).toBe("conflict");
    // 主催はピックとして置くので、主催のピックとは食い違わない。
    expect(submitTargetState("host", pick, "rev2")).toBe("stale");
    const entry = { kind: "entry" as const, addedRevision: "rev1", addedAt: 5 };
    expect(submitTargetState("host", entry, "rev1")).toBe("conflict");
  });

  it("版が分からないときは出しているとだけ言う", () => {
    const existing = {
      kind: "entry" as const,
      addedRevision: "rev1",
      addedAt: 5,
    };
    expect(submitTargetState("member", existing, null)).toBe("submitted");
  });
});

describe("submitKind と submitAction", () => {
  it("主催はピック、メンバーは出した作品として置く", () => {
    expect(submitKind("host")).toBe("pick");
    expect(submitKind("member")).toBe("entry");
  });

  it("出していなければ出す、新しい保存があれば出し直す、それ以外は押せない", () => {
    expect(submitAction("none", false)).toBe("submit");
    expect(submitAction("stale", false)).toBe("resubmit");
    expect(submitAction("submitted", false)).toBeNull();
    expect(submitAction("conflict", false)).toBeNull();
  });

  it("保存していない変更があれば、今の版を出していても出し直せる (種類が違えば押せない)", () => {
    expect(submitAction("submitted", true)).toBe("resubmit");
    expect(submitAction("none", true)).toBe("submit");
    expect(submitAction("conflict", true)).toBeNull();
  });
});

describe("groupSubmitTargets", () => {
  it("スタジオは参加した新しい順、コレクションは並び順にまとめる", () => {
    const groups = groupSubmitTargets(
      [
        row({
          studioId: "studio-a",
          joinedAt: 1,
          collectionId: "a2",
          position: 1,
        }),
        row({
          studioId: "studio-b",
          joinedAt: 9,
          collectionId: "b1",
          position: 0,
        }),
        row({
          studioId: "studio-a",
          joinedAt: 1,
          collectionId: "a1",
          position: 0,
        }),
        row({
          studioId: "studio-c",
          joinedAt: 1,
          collectionId: "c1",
          position: 0,
        }),
      ],
      "rev",
      NOW
    );
    expect(groups.map((group) => group.id)).toEqual([
      "studio-b",
      // 同じ時刻なら ID の大きい順。
      "studio-c",
      "studio-a",
    ]);
    expect(groups[2]?.collections.map((collection) => collection.id)).toEqual([
      "a1",
      "a2",
    ]);
  });

  it("立場から置かれ方を、行から状態と締切を求める", () => {
    const [group] = groupSubmitTargets(
      [
        row({
          role: "host",
          studioVisibility: "unlisted",
          studioLicense: "MIT",
          collectionId: "late",
          deadlineAt: NOW - 1,
          existing: { kind: "pick", addedRevision: "old", addedAt: 7 },
        }),
        row({
          role: "host",
          collectionId: "on-time",
          position: 1,
          deadlineAt: NOW,
        }),
      ],
      "new",
      NOW
    );
    expect(group).toMatchObject({
      kind: "pick",
      visibility: "unlisted",
      defaultLicense: "MIT",
    });
    expect(group?.collections[0]).toMatchObject({
      pastDeadline: true,
      state: "stale",
      addedAt: 7,
    });
    // 締切ちょうどは間に合った扱い。
    expect(group?.collections[1]).toMatchObject({
      pastDeadline: false,
      state: "none",
      addedAt: null,
    });
  });
});

describe("submitStateNote と submitActionLabel", () => {
  it("出していなければ何も添えず、出していれば置かれ方に合わせて言う", () => {
    expect(submitStateNote("entry", "none")).toBe("");
    expect(submitStateNote("entry", "submitted")).toBe("出しています");
    expect(submitStateNote("pick", "submitted")).toBe("置いています");
    expect(submitStateNote("entry", "stale")).toBe(
      "出しています (出した版より新しい保存があります)"
    );
  });

  it("種類が違えば、なぜ出せないかを言う", () => {
    expect(submitStateNote("entry", "conflict")).toMatch(/主催のピック/);
    expect(submitStateNote("pick", "conflict")).toMatch(/メンバーとして/);
  });

  it("送るボタンは操作を、押せなければ今の状態を言う", () => {
    expect(submitActionLabel("entry", "submit")).toBe("出す");
    expect(submitActionLabel("entry", "resubmit")).toBe("出し直す");
    expect(submitActionLabel("entry", null)).toBe("出しています");
    expect(submitActionLabel("pick", "submit")).toBe("置く");
    expect(submitActionLabel("pick", "resubmit")).toBe("置き直す");
    expect(submitActionLabel("pick", null)).toBe("置いています");
  });
});
