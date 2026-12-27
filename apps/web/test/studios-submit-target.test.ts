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
  limitNote,
  publicOnlyNote,
  receivingNote,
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
    studioGistClone: false,
    role: "member",
    joinedAt: 1,
    collectionId: "col-1",
    collectionTitle: "第 1 回",
    position: 0,
    deadlineAt: null,
    opensAt: null,
    closeAtDeadline: false,
    entryLimit: null,
    ownEntries: 0,
    publicOnly: false,
    shareWork: false,
    stageName: null,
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

  it("受付の時期と開始を候補に載せる (#530)", () => {
    const [group] = groupSubmitTargets(
      [
        row({ collectionId: "soon", opensAt: NOW + 1 }),
        row({ collectionId: "now", position: 1, opensAt: NOW }),
        row({
          collectionId: "closed",
          position: 2,
          deadlineAt: NOW - 1,
          closeAtDeadline: true,
        }),
        row({ collectionId: "soft", position: 3, deadlineAt: NOW - 1 }),
      ],
      null,
      NOW
    );
    expect(
      group?.collections.map(({ id, receiving, opensAt }) => ({
        id,
        receiving,
        opensAt,
      }))
    ).toEqual([
      { id: "soon", receiving: "before_open", opensAt: NOW + 1 },
      { id: "now", receiving: "open", opensAt: NOW },
      { id: "closed", receiving: "closed", opensAt: null },
      { id: "soft", receiving: "open", opensAt: null },
    ]);
  });
});

describe("submitStateNote と submitActionLabel", () => {
  it("出していなければ何も添えず、出していれば置かれ方に合わせて言う", () => {
    expect(submitStateNote("entry", "none", "ja")).toBe("");
    expect(submitStateNote("entry", "submitted", "ja")).toBe("提出済み");
    expect(submitStateNote("pick", "submitted", "ja")).toBe("置いています");
    expect(submitStateNote("entry", "stale", "ja")).toBe(
      "提出済み (出した版より新しい保存があります)"
    );
  });

  it("種類が違えば、なぜ出せないかを言う", () => {
    expect(submitStateNote("entry", "conflict", "ja")).toMatch(/主催のピック/);
    expect(submitStateNote("pick", "conflict", "ja")).toMatch(/メンバーとして/);
  });

  it("送るボタンは操作を、押せなければ今の状態を言う", () => {
    expect(submitActionLabel("entry", "submit", "ja")).toBe("出す");
    expect(submitActionLabel("entry", "resubmit", "ja")).toBe("出し直す");
    expect(submitActionLabel("entry", null, "ja")).toBe("提出済み");
    expect(submitActionLabel("pick", "submit", "ja")).toBe("置く");
    expect(submitActionLabel("pick", "resubmit", "ja")).toBe("置き直す");
    expect(submitActionLabel("pick", null, "ja")).toBe("置いています");
  });
});

describe("receivingNote (#530)", () => {
  it("メンバーには、受付前と締切で受付を終えたことを言う", () => {
    expect(receivingNote("entry", "before_open", NOW, "Asia/Tokyo", "ja")).toBe(
      "受付前 (2027/1/15 17:00 から)"
    );
    expect(receivingNote("entry", "closed", null, "Asia/Tokyo", "ja")).toBe(
      "締切で受付を終えました"
    );
    expect(receivingNote("entry", "open", null, "Asia/Tokyo", "ja")).toBe("");
  });

  it("主催のピックは時期に縛られないので何も言わない", () => {
    expect(receivingNote("pick", "before_open", NOW, "Asia/Tokyo", "ja")).toBe(
      ""
    );
    expect(receivingNote("pick", "closed", null, "Asia/Tokyo", "ja")).toBe("");
  });
});

describe("上限 (#531)", () => {
  it("自分の数が上限に達しているかを候補に載せる (ちょうどで達した扱い)", () => {
    const [group] = groupSubmitTargets(
      [
        row({ collectionId: "full", entryLimit: 2, ownEntries: 2 }),
        row({
          collectionId: "room",
          position: 1,
          entryLimit: 2,
          ownEntries: 1,
        }),
        row({ collectionId: "free", position: 2, ownEntries: 9 }),
      ],
      null,
      NOW
    );
    expect(
      group?.collections.map(({ id, entryLimit, limitReached }) => ({
        id,
        entryLimit,
        limitReached,
      }))
    ).toEqual([
      { id: "full", entryLimit: 2, limitReached: true },
      { id: "room", entryLimit: 2, limitReached: false },
      { id: "free", entryLimit: null, limitReached: false },
    ]);
  });

  it("上限に達したメンバーが新しく出すときだけ、取り下げてから出すよう言う", () => {
    expect(limitNote("entry", "none", 1, true, "ja")).toBe(
      "1 人 1 作品までの上限に達しています (出した作品を取り下げてから出せます)"
    );
    // 出し直しは数えない。
    expect(limitNote("entry", "stale", 1, true, "ja")).toBe("");
    expect(limitNote("entry", "submitted", 1, true, "ja")).toBe("");
    // 達していなければ、上限だけを言う。
    expect(limitNote("entry", "none", 3, false, "ja")).toBe("1 人 3 作品まで");
    expect(limitNote("entry", "none", null, false, "ja")).toBe("");
  });

  it("主催のピックは数えないので何も言わない", () => {
    expect(limitNote("pick", "none", 1, true, "ja")).toBe("");
  });
});

describe("公開作品だけ (#532)", () => {
  it("条件を候補に載せる", () => {
    const [group] = groupSubmitTargets(
      [row({ collectionId: "contest", publicOnly: true })],
      null,
      NOW
    );
    expect(group?.collections[0]?.publicOnly).toBe(true);
  });

  it("メンバーには条件を、限定公開の作品なら切り替えるよう言う。ピックには言わない", () => {
    expect(publicOnlyNote("entry", true, "public", "ja")).toBe("公開作品だけ");
    expect(publicOnlyNote("entry", true, "unlisted", "ja")).toBe(
      "公開作品だけを受け付けます (公開に切り替えると出せます)"
    );
    expect(publicOnlyNote("entry", false, "unlisted", "ja")).toBe("");
    expect(publicOnlyNote("pick", true, "unlisted", "ja")).toBe("");
  });
});

describe("作業中を見せ合う (#859)", () => {
  it("設定を候補に載せる (告知に使う)", () => {
    const [group] = groupSubmitTargets(
      [
        row({ collectionId: "shared", position: 0, shareWork: true }),
        row({ collectionId: "plain", position: 1 }),
      ],
      null,
      NOW
    );
    expect(group?.collections.map((c) => [c.id, c.shareWork])).toEqual([
      ["shared", true],
      ["plain", false],
    ]);
  });
});
