/**
 * スタジオで誰が何を見られ、何をできるか (#207 / #282 / #283)。
 *
 * 約束は 4 つ: `members` のスタジオは非所属者に中身を何も出さない / `members` の間に
 * 出された限定公開の作品は、範囲を広げても非所属者に出さない / メンバーに他人の作品を
 * 出させない / 準備中のコレクションをメンバーにも非所属者にも見せない。
 */

import { describe, expect, it } from "vitest";

import {
  canAddEntry,
  canChangeHost,
  canDeleteStudio,
  canHideCode,
  canManageStudio,
  canViewStudio,
  canJoinOpen,
  joinStopped,
  studioDescriptionsShown,
  canRemoveMember,
  canRestoreMember,
  canWithdraw,
  entryExposure,
  entryLimitReached,
  hostActions,
  isAfterDeadline,
  isCodeHidden,
  isEntryShown,
  isEntryVisible,
  isListedVisibility,
  isOutward,
  isWidening,
  publicOnlyBlocks,
  receivingState,
  visibleCollections,
  widening,
} from "../src/lib/studios/access";

const HOST = 1;
const MEMBER = 2;
const OTHER_MEMBER = 3;

const open = {
  studioArchivedAt: null,
  collectionDraft: false,
  receiving: "open",
  entryLimit: null,
  ownEntries: 0,
  publicOnly: false,
} as const;
const ownWork = {
  ownerId: MEMBER,
  currentRevision: "abc",
  entered: false,
  visibility: "unlisted",
} as const;

describe("canViewStudio", () => {
  it("主催とメンバーは、どちらの見える範囲でも見られる", () => {
    for (const visibility of ["members", "unlisted", "public"] as const) {
      expect(canViewStudio("host", visibility)).toBe(true);
      expect(canViewStudio("member", visibility)).toBe(true);
    }
  });

  it("非所属者 (未ログインを含む) は members のスタジオを見られない", () => {
    expect(canViewStudio(null, "members")).toBe(false);
  });

  it("非所属者も unlisted のスタジオは見られる", () => {
    expect(canViewStudio(null, "unlisted")).toBe(true);
  });

  it("public は誰が見られるかが unlisted と同じ (#455)", () => {
    expect(canViewStudio(null, "public")).toBe(true);
  });
});

describe("isOutward / isListedVisibility (#455)", () => {
  it("外に開いているのは members 以外", () => {
    expect(isOutward("members")).toBe(false);
    expect(isOutward("unlisted")).toBe(true);
    expect(isOutward("public")).toBe(true);
  });

  it("一覧に載るのは public だけ", () => {
    expect(isListedVisibility("members")).toBe(false);
    expect(isListedVisibility("unlisted")).toBe(false);
    expect(isListedVisibility("public")).toBe(true);
  });
});

describe("isEntryVisible", () => {
  it("所属者には、出した時点の範囲にかかわらず全部見せる", () => {
    for (const role of ["host", "member"] as const) {
      for (const exposed of [false, true]) {
        for (const sketch of ["public", "unlisted"] as const) {
          expect(isEntryVisible(role, exposed, sketch)).toBe(true);
        }
      }
    }
  });

  it("非所属者には公開作品を見せる", () => {
    expect(isEntryVisible(null, false, "public")).toBe(true);
    expect(isEntryVisible(null, true, "public")).toBe(true);
  });

  it("非所属者には、外に開いた後に出された限定公開の作品を見せる", () => {
    expect(isEntryVisible(null, true, "unlisted")).toBe(true);
  });

  it("members の間に出された限定公開の作品は、非所属者に見せない", () => {
    expect(isEntryVisible(null, false, "unlisted")).toBe(false);
  });
});

describe("entryExposure", () => {
  it("members 以外のスタジオに出した作品は、外に出ることを承知で出したと記録する", () => {
    expect(entryExposure("members")).toBe(false);
    expect(entryExposure("unlisted")).toBe(true);
    expect(entryExposure("public")).toBe(true);
  });
});

describe("canJoinOpen", () => {
  const openStudio = {
    visibility: "unlisted",
    joinPolicy: "open",
    archivedAt: null,
    moderationHold: null,
  } as const;

  it("unlisted かつ open で受付中なら、非所属者は参加できる", () => {
    expect(canJoinOpen(null, openStudio)).toBe(true);
  });

  it("public かつ open でも、非所属者は参加できる (#455)", () => {
    expect(canJoinOpen(null, { ...openStudio, visibility: "public" })).toBe(
      true
    );
  });

  it("既に所属していれば参加の導線は出さない", () => {
    expect(canJoinOpen("member", openStudio)).toBe(false);
    expect(canJoinOpen("host", openStudio)).toBe(false);
  });

  it("invite のスタジオには招待 URL でしか参加できない", () => {
    expect(canJoinOpen(null, { ...openStudio, joinPolicy: "invite" })).toBe(
      false
    );
  });

  it("members のスタジオには参加の導線を出さない (見えない人は押せない)", () => {
    expect(canJoinOpen(null, { ...openStudio, visibility: "members" })).toBe(
      false
    );
  });

  it("受付を閉じたスタジオには新しく参加できない", () => {
    expect(canJoinOpen(null, { ...openStudio, archivedAt: 100 })).toBe(false);
  });

  it("運営が制限したスタジオには新しく参加できない (#529)", () => {
    expect(canJoinOpen(null, { ...openStudio, moderationHold: "hidden" })).toBe(
      false
    );
  });

  it("通報がたまって仮に外している間は参加を止めない (#529)", () => {
    expect(
      canJoinOpen(null, { ...openStudio, moderationHold: "pending" })
    ).toBe(true);
  });
});

describe("joinStopped / studioDescriptionsShown (#529)", () => {
  it("運営が制限した (hidden) ときだけ参加を止め、説明文を伏せる", () => {
    expect(joinStopped("hidden")).toBe(true);
    expect(studioDescriptionsShown("hidden")).toBe(false);
  });

  it("仮に外している (pending) 間と処分の無いときは止めも伏せもしない", () => {
    for (const hold of ["pending", null] as const) {
      expect(joinStopped(hold)).toBe(false);
      expect(studioDescriptionsShown(hold)).toBe(true);
    }
  });
});

describe("isWidening / widening", () => {
  it("members から unlisted は広げる操作 (外に開く)", () => {
    expect(isWidening("members", "unlisted")).toBe(true);
    expect(widening("members", "unlisted")).toBe("outward");
  });

  it("members から public は外に開く操作として確かめる (一覧に載ることも含む)", () => {
    expect(isWidening("members", "public")).toBe(true);
    expect(widening("members", "public")).toBe("outward");
  });

  it("unlisted から public は一覧に載せる広げる操作 (#455)", () => {
    expect(isWidening("unlisted", "public")).toBe(true);
    expect(widening("unlisted", "public")).toBe("listed");
  });

  it("同じ範囲のまま・狭める操作は広げる操作ではない", () => {
    for (const [from, to] of [
      ["members", "members"],
      ["unlisted", "unlisted"],
      ["public", "public"],
      ["unlisted", "members"],
      ["public", "unlisted"],
      ["public", "members"],
    ] as const) {
      expect(isWidening(from, to)).toBe(false);
      expect(widening(from, to)).toBeNull();
    }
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
        entered: false,
        visibility: "unlisted",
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
        entered: false,
        visibility: "unlisted",
      })
    ).toMatchObject({ allowed: false, reason: "not_saved" });
  });

  it("受付前・締切で受付を終えたコレクションにはメンバーは出せない (#530)", () => {
    expect(
      canAddEntry(
        "member",
        MEMBER,
        { ...open, receiving: "before_open" },
        ownWork
      )
    ).toMatchObject({ allowed: false, reason: "not_open" });
    expect(
      canAddEntry("member", MEMBER, { ...open, receiving: "closed" }, ownWork)
    ).toMatchObject({ allowed: false, reason: "closed" });
  });

  it("1 人が出せる数の上限に達したメンバーは、新しい作品を出せない (#531)", () => {
    const full = { ...open, entryLimit: 2, ownEntries: 2 };
    expect(canAddEntry("member", MEMBER, full, ownWork)).toMatchObject({
      allowed: false,
      reason: "limit_reached",
    });
    // 上限の 1 つ手前なら出せる。
    expect(
      canAddEntry("member", MEMBER, { ...full, ownEntries: 1 }, ownWork)
    ).toEqual({ allowed: true, kind: "entry" });
  });

  it("上限に達していても、出している作品の出し直しは数えない (#531)", () => {
    // 上限を後から下げて超えている場合も、出し直しはできる。
    const over = { ...open, entryLimit: 1, ownEntries: 3 };
    expect(
      canAddEntry("member", MEMBER, over, { ...ownWork, entered: true })
    ).toEqual({ allowed: true, kind: "entry" });
  });

  it("主催のピックは上限に数えず、縛られない (#531)", () => {
    const full = { ...open, entryLimit: 1, ownEntries: 5 };
    expect(canAddEntry("host", HOST, full, ownWork)).toEqual({
      allowed: true,
      kind: "pick",
    });
  });

  it("公開作品だけのコレクションには、メンバーは限定公開の作品を出せない (出し直しも) (#532)", () => {
    const publicOnly = { ...open, publicOnly: true };
    expect(canAddEntry("member", MEMBER, publicOnly, ownWork)).toMatchObject({
      allowed: false,
      reason: "not_public",
    });
    expect(
      canAddEntry("member", MEMBER, publicOnly, { ...ownWork, entered: true })
    ).toMatchObject({ allowed: false, reason: "not_public" });
    expect(
      canAddEntry("member", MEMBER, publicOnly, {
        ...ownWork,
        visibility: "public",
      })
    ).toEqual({ allowed: true, kind: "entry" });
  });

  it("主催のピックは公開作品の条件に縛られない (#532)", () => {
    expect(
      canAddEntry("host", HOST, { ...open, publicOnly: true }, ownWork)
    ).toEqual({ allowed: true, kind: "pick" });
  });

  it("主催のピックは受付の期間に縛られない (#530)", () => {
    for (const receiving of ["before_open", "closed"] as const) {
      expect(
        canAddEntry("host", HOST, { ...open, receiving }, ownWork)
      ).toEqual({ allowed: true, kind: "pick" });
    }
  });
});

describe("canWithdraw", () => {
  it("メンバーは自分が出したものだけ取り下げられる", () => {
    expect(canWithdraw("member", MEMBER, null, MEMBER, "open")).toBe(true);
    expect(canWithdraw("member", MEMBER, null, OTHER_MEMBER, "open")).toBe(
      false
    );
  });

  it("主催は誰のものでも外せる", () => {
    expect(canWithdraw("host", HOST, null, MEMBER, "open")).toBe(true);
  });

  it("非所属者と受付を閉じたスタジオでは外せない", () => {
    expect(canWithdraw(null, MEMBER, null, MEMBER, "open")).toBe(false);
    expect(canWithdraw("host", HOST, 100, MEMBER, "open")).toBe(false);
    expect(canWithdraw("member", MEMBER, 100, MEMBER, "open")).toBe(false);
  });

  it("締切で受付を終えたコレクションでは、メンバーは取り下げられないが主催は外せる (#530)", () => {
    expect(canWithdraw("member", MEMBER, null, MEMBER, "closed")).toBe(false);
    expect(canWithdraw("host", HOST, null, MEMBER, "closed")).toBe(true);
  });

  it("受付前のコレクションでは取り下げられる (受付の開始を後から先へ動かした場合)", () => {
    expect(canWithdraw("member", MEMBER, null, MEMBER, "before_open")).toBe(
      true
    );
  });
});

describe("receivingState (#530)", () => {
  const window = { opensAt: 1000, deadlineAt: 2000, closeAtDeadline: true };

  it("開始の前は受付前、開始ちょうどからは受付中", () => {
    expect(receivingState(window, 999)).toBe("before_open");
    expect(receivingState(window, 1000)).toBe("open");
  });

  it("締切ちょうどは受付中 (間に合った扱い)、過ぎたら受付を終える", () => {
    expect(receivingState(window, 2000)).toBe("open");
    expect(receivingState(window, 2001)).toBe("closed");
  });

  it("締切で止めない (既定) なら、締切を過ぎても受付中", () => {
    expect(receivingState({ ...window, closeAtDeadline: false }, 2001)).toBe(
      "open"
    );
  });

  it("開始も締切も無ければいつでも受付中", () => {
    const always = { opensAt: null, deadlineAt: null, closeAtDeadline: false };
    expect(receivingState(always, 0)).toBe("open");
    expect(receivingState(always, Number.MAX_SAFE_INTEGER)).toBe("open");
  });

  it("締切が無ければ、止める指定があっても止まらない", () => {
    expect(
      receivingState(
        { opensAt: null, deadlineAt: null, closeAtDeadline: true },
        5
      )
    ).toBe("open");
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

  const ids = (list: readonly { id: string }[]) => list.map((c) => c.id);

  it("主催には準備中も含めて全部、並びを保って見せる", () => {
    expect(ids(visibleCollections("host", "members", collections))).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("メンバーには準備中を見せない", () => {
    expect(ids(visibleCollections("member", "members", collections))).toEqual([
      "a",
      "c",
    ]);
  });

  it("members のスタジオでは、非所属者には何も見せない", () => {
    expect(visibleCollections(null, "members", collections)).toEqual([]);
  });

  it("unlisted のスタジオでは、非所属者にも準備中以外を見せる", () => {
    expect(ids(visibleCollections(null, "unlisted", collections))).toEqual([
      "a",
      "c",
    ]);
  });
});

describe("canChangeHost", () => {
  // 作成者 (owner) は 10、共同主催は 11 と 12、メンバーは 20、非所属者は 30。
  const owner = { userId: 10, role: "host", isOwner: true } as const;
  const coHost = { userId: 11, role: "host", isOwner: false } as const;
  const otherCoHost = { userId: 12, role: "host", isOwner: false } as const;
  const member = { userId: 20, role: "member", isOwner: false } as const;
  const outsider = { userId: 30, role: null, isOwner: false } as const;

  it("作成者はメンバーを主催にできる", () => {
    expect(canChangeHost("promote", owner, member)).toBe(true);
  });

  it("作成者でない主催はメンバーを主催にできない", () => {
    expect(canChangeHost("promote", coHost, member)).toBe(false);
  });

  it("メンバーも非所属者も、自分を含めて誰も主催にできない", () => {
    expect(canChangeHost("promote", member, member)).toBe(false);
    expect(canChangeHost("promote", member, coHost)).toBe(false);
    expect(canChangeHost("promote", outsider, member)).toBe(false);
  });

  it("既に主催の人・非所属者は主催にする対象にならない", () => {
    expect(canChangeHost("promote", owner, coHost)).toBe(false);
    expect(canChangeHost("promote", owner, outsider)).toBe(false);
  });

  it("作成者は共同主催を外せる", () => {
    expect(canChangeHost("demote", owner, coHost)).toBe(true);
  });

  it("共同主催は自分で降りられるが、ほかの共同主催は外せない", () => {
    expect(canChangeHost("demote", coHost, coHost)).toBe(true);
    expect(canChangeHost("demote", coHost, otherCoHost)).toBe(false);
  });

  it("作成者は誰からも (自分からも) 外されない", () => {
    expect(canChangeHost("demote", owner, owner)).toBe(false);
    expect(canChangeHost("demote", coHost, owner)).toBe(false);
  });

  it("メンバーは外す対象にならず、メンバーには外せない", () => {
    expect(canChangeHost("demote", owner, member)).toBe(false);
    expect(canChangeHost("demote", member, member)).toBe(false);
    expect(canChangeHost("demote", member, coHost)).toBe(false);
  });

  it("非所属者は何もできない (同じ人を名乗っても)", () => {
    const formerHost = { userId: 11, role: null, isOwner: false } as const;
    expect(canChangeHost("demote", formerHost, coHost)).toBe(false);
  });
});

describe("hostActions", () => {
  const owner = { userId: 10, role: "host", isOwner: true } as const;
  const coHost = { userId: 11, role: "host", isOwner: false } as const;
  const member = { userId: 20, role: "member", isOwner: false } as const;

  it("作成者には、メンバーの行に「主催にする」、共同主催の行に「主催から外す」", () => {
    expect(hostActions(owner, member)).toEqual(["promote"]);
    expect(hostActions(owner, coHost)).toEqual(["remove"]);
    expect(hostActions(owner, owner)).toEqual([]);
  });

  it("共同主催には、自分の行にだけ「主催を降りる」", () => {
    expect(hostActions(coHost, coHost)).toEqual(["stepDown"]);
    expect(hostActions(coHost, member)).toEqual([]);
    expect(hostActions(coHost, owner)).toEqual([]);
  });

  it("メンバーと非所属者には何も出さない", () => {
    expect(hostActions(member, member)).toEqual([]);
    expect(hostActions(member, coHost)).toEqual([]);
    expect(hostActions(null, member)).toEqual([]);
  });
});

describe("isEntryShown", () => {
  // 主催は 1、メンバーは 2 と 3。作品はメンバー 2 が出したもの。
  const own = {
    kind: "entry",
    addedBy: MEMBER,
    exposed: false,
    sketchVisibility: "unlisted",
  } as const;
  const pick = { ...own, kind: "pick", addedBy: HOST } as const;

  it("主催だけでないコレクションは、今の規則 (isEntryVisible) のまま", () => {
    expect(isEntryShown("member", OTHER_MEMBER, false, own)).toBe(true);
    expect(isEntryShown(null, null, false, own)).toBe(false);
    expect(
      isEntryShown(null, null, false, { ...own, sketchVisibility: "public" })
    ).toBe(true);
  });

  it("主催だけのコレクションでは、主催には全部見える", () => {
    expect(isEntryShown("host", HOST, true, own)).toBe(true);
    expect(isEntryShown("host", HOST, true, pick)).toBe(true);
  });

  it("メンバーには自分が出した作品だけ。ほかのメンバーの作品は見えない", () => {
    expect(isEntryShown("member", MEMBER, true, own)).toBe(true);
    expect(isEntryShown("member", OTHER_MEMBER, true, own)).toBe(false);
  });

  it("公開の作品でも、外に開いた後に出された作品でも、ほかのメンバーには見えない", () => {
    expect(
      isEntryShown("member", OTHER_MEMBER, true, {
        ...own,
        sketchVisibility: "public",
        exposed: true,
      })
    ).toBe(false);
  });

  it("非所属者には、主催だけのコレクションの作品は exposed でも見えない", () => {
    expect(
      isEntryShown(null, null, true, {
        ...own,
        sketchVisibility: "public",
        exposed: true,
      })
    ).toBe(false);
  });

  it("主催のピックは主催だけのコレクションでも見える (非所属者には今の規則で)", () => {
    expect(isEntryShown("member", OTHER_MEMBER, true, pick)).toBe(true);
    expect(isEntryShown(null, null, true, pick)).toBe(false);
    expect(
      isEntryShown(null, null, true, { ...pick, sketchVisibility: "public" })
    ).toBe(true);
  });
});

describe("canHideCode", () => {
  it("コードを隠せるのは、限定公開の作品の主催のピックだけ", () => {
    expect(canHideCode("pick", "unlisted")).toBe(true);
    expect(canHideCode("pick", "public")).toBe(false);
    expect(canHideCode("entry", "unlisted")).toBe(false);
  });
});

describe("isCodeHidden", () => {
  it("隠すフラグがあり、作品が限定公開のままなら隠す", () => {
    expect(isCodeHidden(true, "unlisted")).toBe(true);
    expect(isCodeHidden(false, "unlisted")).toBe(false);
  });

  it("置いた後に作品が公開になったら隠さない (フィードからコードが見える)", () => {
    expect(isCodeHidden(true, "public")).toBe(false);
  });
});

describe("canDeleteStudio / canRemoveMember / canRestoreMember (#364)", () => {
  // 作成者 (owner) は 10、共同主催は 11、メンバーは 20 と 21、非所属者は 30。
  const owner = { userId: 10, role: "host", isOwner: true } as const;
  const coHost = { userId: 11, role: "host", isOwner: false } as const;
  const member = { userId: 20, role: "member", isOwner: false } as const;
  const otherMember = { userId: 21, role: "member", isOwner: false } as const;
  const outsider = { userId: 30, role: null, isOwner: false } as const;

  it("スタジオを削除できるのは作成者だけ", () => {
    expect(canDeleteStudio(owner)).toBe(true);
    expect(canDeleteStudio(coHost)).toBe(false);
    expect(canDeleteStudio(member)).toBe(false);
    expect(canDeleteStudio(outsider)).toBe(false);
    expect(canDeleteStudio(null)).toBe(false);
  });

  it("作成者も共同主催もメンバーを外せる", () => {
    expect(canRemoveMember(owner, member)).toBe(true);
    expect(canRemoveMember(coHost, member)).toBe(true);
  });

  it("メンバー・非所属者・未ログインは誰も外せない", () => {
    expect(canRemoveMember(member, otherMember)).toBe(false);
    expect(canRemoveMember(outsider, member)).toBe(false);
    expect(canRemoveMember(null, member)).toBe(false);
  });

  it("主催は外す対象にならない (共同主催は先に主催から外す)", () => {
    expect(canRemoveMember(owner, coHost)).toBe(false);
    expect(canRemoveMember(coHost, owner)).toBe(false);
  });

  it("自分自身と作成者は外せない", () => {
    expect(canRemoveMember(coHost, coHost)).toBe(false);
    // 作成者は主催から外せないので member にはならないが、もし行がずれても外さない。
    expect(
      canRemoveMember(coHost, { userId: 10, role: "member", isOwner: true })
    ).toBe(false);
  });

  it("所属していない人は外す対象にならない", () => {
    expect(canRemoveMember(owner, outsider)).toBe(false);
  });

  it("外した人を戻せるのは主催", () => {
    expect(canRestoreMember(owner)).toBe(true);
    expect(canRestoreMember(coHost)).toBe(true);
    expect(canRestoreMember(member)).toBe(false);
    expect(canRestoreMember(outsider)).toBe(false);
    expect(canRestoreMember(null)).toBe(false);
  });
});

describe("entryLimitReached (#531)", () => {
  it("上限ちょうどで達した扱い、手前は達していない", () => {
    expect(entryLimitReached(3, 2)).toBe(false);
    expect(entryLimitReached(3, 3)).toBe(true);
    expect(entryLimitReached(3, 4)).toBe(true);
  });

  it("上限なし (null) はいくつ出していても達しない", () => {
    expect(entryLimitReached(null, 1000)).toBe(false);
  });
});

describe("publicOnlyBlocks (#532)", () => {
  it("条件付きのコレクションで、メンバーの限定公開の作品だけを止める", () => {
    expect(publicOnlyBlocks("entry", true, "unlisted")).toBe(true);
    expect(publicOnlyBlocks("entry", true, "public")).toBe(false);
    expect(publicOnlyBlocks("entry", false, "unlisted")).toBe(false);
    expect(publicOnlyBlocks("pick", true, "unlisted")).toBe(false);
  });
});
