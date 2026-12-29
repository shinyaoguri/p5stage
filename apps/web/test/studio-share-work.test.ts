/**
 * コレクションの「作業中を見せ合う」(#859 / ADR 0131 の段階 2) の純ロジック。
 *
 * 自動の回を立てる判断 (`planStudioLiveSince`)・ライブ中か (`isStudioLive`)・作者の覚え書きと
 * 宛先に載せる「この回はスタジオに見せない」・閲覧者の印 (見せ合うコレクションで結び付いたか)・
 * スタジオの棚の絞り込み・エディタの表示。D1 を当てる側は `studios-live-tie-store.test.ts`。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  broadcastNotice,
  parseLiveMessage,
  parseStudioShareRequest,
  studioShareRequest,
} from "../src/lib/live/message";
import {
  AUTHOR_CHANNEL_URL,
  authorChannelUrl,
  isAuthorChannelRequest,
  isStudioLive,
  planStudioLiveSince,
  readStudioAuto,
  readStudioShareOff,
  readStudioShareOffFrom,
  type StudioLiveSubject,
} from "../src/lib/live/presence";
import {
  readTieAttachment,
  readViewerTie,
  viewerChannelUrl,
} from "../src/lib/live/reactions";
import { NO_STUDIO_TIE, seesStudioLive } from "../src/lib/studios/live-tie";
import { pickStudioLive } from "../src/lib/studios/live";
import {
  authorLiveUrl,
  liveView,
  readStudioShareOff as readTabShareOff,
  writeStudioShareOff,
} from "../src/scripts/sketch/author-presence";
import { broadcastIndicatorView } from "../src/scripts/sketch/broadcast-indicator";
import {
  liveStatusLine,
  studioShareItemView,
  type ShareState,
} from "../src/scripts/sketch/share-menu";

const TIED = { tied: true, shared: false } as const;
const SHARED = { tied: true, shared: true } as const;

const subject = (
  overrides: Partial<StudioLiveSubject> = {}
): StudioLiveSubject => ({
  visibility: "unlisted",
  currentRevision: "rev",
  gistDeletedAt: null,
  liveSince: null,
  studioLiveSince: null,
  studioLiveAuto: false,
  ...overrides,
});

const wish = (
  overrides: Partial<Parameters<typeof planStudioLiveSince>[1]>
) => ({
  explicit: false,
  auto: false,
  tie: NO_STUDIO_TIE,
  publicLive: false,
  ...overrides,
});

describe("planStudioLiveSince (#859)", () => {
  it("作者が在席していて見せ合うコレクションで結び付いていれば、自動の回を立てる", () => {
    expect(
      planStudioLiveSince(subject(), wish({ auto: true, tie: SHARED }))
    ).toEqual({ write: "start", live: true, auto: true });
  });

  it("公開作品にも自動の回を立てる", () => {
    expect(
      planStudioLiveSince(
        subject({ visibility: "public" }),
        wish({ auto: true, tie: SHARED })
      )
    ).toEqual({ write: "start", live: true, auto: true });
  });

  it("普通のコレクションでしか結び付いていなければ、自動の回は立てない", () => {
    expect(
      planStudioLiveSince(subject(), wish({ auto: true, tie: TIED }))
    ).toEqual({ write: null, live: false, auto: false });
  });

  it("止めている (auto が偽) なら立てず、立っていれば下ろす", () => {
    expect(
      planStudioLiveSince(subject(), wish({ auto: false, tie: SHARED }))
    ).toEqual({ write: null, live: false, auto: false });
    expect(
      planStudioLiveSince(
        subject({ studioLiveSince: 1, studioLiveAuto: true }),
        wish({ auto: false, tie: SHARED })
      )
    ).toEqual({ write: "end", live: false, auto: false });
  });

  it("公開のライブが立っていれば、自動の回は立てない (公開のライブが包む)", () => {
    expect(
      planStudioLiveSince(
        subject({ visibility: "public" }),
        wish({ auto: true, tie: SHARED, publicLive: true })
      )
    ).toEqual({ write: null, live: false, auto: false });
  });

  it("凍結した・書き出していない作品には立てない", () => {
    for (const s of [
      subject({ gistDeletedAt: 1 }),
      subject({ currentRevision: null }),
    ]) {
      expect(
        planStudioLiveSince(s, wish({ auto: true, tie: SHARED })).live
      ).toBe(false);
    }
  });

  it("作者が選んだ回が先。自動の回の最中に選べば、向きだけを書き換える", () => {
    expect(
      planStudioLiveSince(
        subject({ studioLiveSince: 1, studioLiveAuto: true }),
        wish({ explicit: true, auto: true, tie: SHARED })
      )
    ).toEqual({ write: "mode", live: true, auto: false });
    expect(
      planStudioLiveSince(
        subject({ studioLiveSince: 1, studioLiveAuto: false }),
        wish({ explicit: false, auto: true, tie: SHARED })
      )
    ).toEqual({ write: "mode", live: true, auto: true });
  });

  it("立っていて向きも同じなら書かない", () => {
    expect(
      planStudioLiveSince(
        subject({ studioLiveSince: 1, studioLiveAuto: true }),
        wish({ auto: true, tie: SHARED })
      )
    ).toEqual({ write: null, live: true, auto: true });
  });

  it("行が無ければ何もしない", () => {
    expect(
      planStudioLiveSince(null, wish({ auto: true, tie: SHARED }))
    ).toEqual({ write: null, live: false, auto: false });
  });
});

describe("isStudioLive (#859)", () => {
  it("自動の回は公開作品でもライブ中。公開のライブが立っていればそちらに譲る", () => {
    const auto = subject({
      visibility: "public",
      studioLiveSince: 1,
      studioLiveAuto: true,
    });
    expect(isStudioLive(auto)).toBe(true);
    expect(isStudioLive({ ...auto, liveSince: 2 })).toBe(false);
  });

  it("作者が選んだ回は限定公開だけ (段階 1 のまま)", () => {
    const chosen = subject({ studioLiveSince: 1 });
    expect(isStudioLive(chosen)).toBe(true);
    expect(isStudioLive({ ...chosen, visibility: "public" })).toBe(false);
  });

  it("凍結した作品はライブ中ではない", () => {
    expect(
      isStudioLive(
        subject({ studioLiveSince: 1, studioLiveAuto: true, gistDeletedAt: 1 })
      )
    ).toBe(false);
  });
});

describe("seesStudioLive", () => {
  it("自動の回は見せ合うコレクションで結び付いた人だけ。選んだ回は結び付いた人", () => {
    expect(seesStudioLive(SHARED, true)).toBe(true);
    expect(seesStudioLive(TIED, true)).toBe(false);
    expect(seesStudioLive(TIED, false)).toBe(true);
    expect(seesStudioLive(NO_STUDIO_TIE, false)).toBe(false);
  });
});

describe("作者の覚え書きと宛先の「この回はスタジオに見せない」", () => {
  it("覚え書きから読む。形が崩れていれば止めている側に倒す", () => {
    expect(readStudioShareOff({ connectedAt: 1 })).toBe(false);
    expect(readStudioShareOff({ connectedAt: 1, studioShareOff: true })).toBe(
      true
    );
    expect(readStudioShareOff(null)).toBe(true);
    expect(readStudioShareOff({ studioShareOff: false })).toBe(true);
  });

  it("自動の回かは、スタジオのライブ中と書かれているときだけ真", () => {
    expect(
      readStudioAuto({ connectedAt: 1, studioOnAir: true, studioAuto: true })
    ).toBe(true);
    expect(readStudioAuto({ connectedAt: 1, studioAuto: true })).toBe(false);
  });

  it("作者の接続の宛先に載せ、DO はそれを読む。宛先は作者の接続のまま", () => {
    const off = authorChannelUrl(true);
    expect(isAuthorChannelRequest(off)).toBe(true);
    expect(readStudioShareOffFrom(off)).toBe(true);
    expect(authorChannelUrl(false)).toBe(AUTHOR_CHANNEL_URL);
    expect(readStudioShareOffFrom(authorChannelUrl(false))).toBe(false);
    expect(readStudioShareOffFrom("not a url")).toBe(false);
  });

  it("エディタは繋ぐ URL に載せる", () => {
    const url = authorLiveUrl(
      "https://p5stage.example",
      "AbCdEfGhIjKlMnOp",
      true
    );
    expect(readStudioShareOffFrom(url)).toBe(true);
    expect(
      readStudioShareOffFrom(
        authorLiveUrl("https://p5stage.example", "AbCdEfGhIjKlMnOp")
      )
    ).toBe(false);
  });
});

describe("タブの記憶 (#859)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("書いて読み、戻すと消える。作品ごとに分かれる", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    expect(readTabShareOff("A")).toBe(false);
    writeStudioShareOff("A", true);
    expect(readTabShareOff("A")).toBe(true);
    expect(readTabShareOff("B")).toBe(false);
    writeStudioShareOff("A", false);
    expect(readTabShareOff("A")).toBe(false);
  });

  it("使えない環境では止めていないとして読む (書けなくても投げない)", () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => {
          throw new Error("denied");
        },
      },
    });
    expect(readTabShareOff("A")).toBe(false);
    expect(() => writeStudioShareOff("A", true)).not.toThrow();
  });
});

describe("メッセージ (#859)", () => {
  it("「この回はスタジオに見せない」を往復できる。形が違えば読まない", () => {
    expect(parseStudioShareRequest(studioShareRequest(true))).toBe(true);
    expect(parseStudioShareRequest(studioShareRequest(false))).toBe(false);
    expect(parseStudioShareRequest('{"type":"studioShare"}')).toBeNull();
    expect(parseStudioShareRequest('{"type":"live","off":true}')).toBeNull();
    expect(parseStudioShareRequest("x".repeat(100))).toBeNull();
    expect(parseStudioShareRequest(1)).toBeNull();
  });

  it("自動の回の印はスタジオのライブ中だけ載り、読める", () => {
    expect(parseLiveMessage(broadcastNotice(true, 2, true, true))).toEqual({
      type: "broadcast",
      live: true,
      viewers: 2,
      studio: true,
      auto: true,
    });
    expect(
      parseLiveMessage(broadcastNotice(true, 2, false, true))
    ).toMatchObject({ studio: false, auto: false });
    expect(
      parseLiveMessage(
        JSON.stringify({ type: "broadcast", live: true, auto: true })
      )
    ).toMatchObject({ studio: false, auto: false });
  });
});

describe("閲覧者の印 (#859)", () => {
  it("見せ合うコレクションで結び付いた閲覧者には shared を書き、DO が読む", () => {
    expect(readViewerTie(viewerChannelUrl(null, SHARED))).toEqual(SHARED);
    expect(readViewerTie(viewerChannelUrl(null, TIED))).toEqual(TIED);
    expect(readViewerTie(viewerChannelUrl(null))).toEqual(NO_STUDIO_TIE);
  });

  it("結び付いていない shared は書かない・読まない", () => {
    expect(
      readViewerTie(viewerChannelUrl(null, { tied: false, shared: true }))
    ).toEqual(NO_STUDIO_TIE);
    expect(
      readViewerTie("https://sketch-channel.internal/viewer?shared=1")
    ).toEqual(NO_STUDIO_TIE);
    expect(
      readViewerTie("https://sketch-channel.internal/author?member=1&shared=1")
    ).toEqual(NO_STUDIO_TIE);
  });

  it("覚え書きから読む", () => {
    expect(readTieAttachment({ member: true, shared: true })).toEqual(SHARED);
    expect(readTieAttachment({ member: true })).toEqual(TIED);
    expect(readTieAttachment({ shared: true })).toEqual(NO_STUDIO_TIE);
    expect(readTieAttachment(null)).toEqual(NO_STUDIO_TIE);
  });
});

describe("pickStudioLive の自動の回 (#859)", () => {
  const sketch = (
    id: string,
    flags: {
      liveSince?: number | null;
      studioLiveSince?: number | null;
      studioLiveAuto?: boolean;
    }
  ) => ({
    id,
    forkedFromSketchId: null,
    liveSince: flags.liveSince ?? null,
    studioLiveSince: flags.studioLiveSince ?? null,
    studioLiveAuto: flags.studioLiveAuto ?? false,
  });
  const collection = (ids: readonly string[], shareWork: boolean) => ({
    collection: { templateSketchId: null, shareWork },
    entries: ids.map((id) => ({ sketch: { id } })),
  });

  it("自動の回は見せ合うコレクションに関わる作品だけを並べる", () => {
    const auto = sketch("a", { studioLiveSince: 1, studioLiveAuto: true });
    expect(pickStudioLive([auto], [collection(["a"], false)], 8)).toEqual([]);
    expect(pickStudioLive([auto], [collection(["a"], true)], 8)).toEqual([
      auto,
    ]);
  });

  it("作者が選んだ回と公開のライブは、どのコレクションの線でも並べる (段階 1 のまま)", () => {
    const chosen = sketch("b", { studioLiveSince: 1 });
    const open = sketch("c", { liveSince: 1 });
    expect(
      pickStudioLive([chosen, open], [collection(["b", "c"], false)], 8)
    ).toEqual([chosen, open]);
  });
});

const EDITOR: ShareState = {
  sketchId: "AbCdEfGhIjKlMnOp",
  manages: true,
  listingHold: null,
  moderationHold: null,
  presence: "off",
  live: false,
  viewers: null,
  visibility: "unlisted",
  frozen: false,
  studioTied: true,
  studioShared: true,
  studioShareOff: false,
  studioAuto: false,
  liveReleased: true,
  studioReleased: true,
  liveHidden: false,
  saved: true,
};

describe("エディタの表示 (#859)", () => {
  it("選んでいなくても、自動の回で所属者に見えている間はライブ中として見せる", () => {
    expect(liveView("connected", false, true, true)).toBe("connected");
    expect(liveView("connected", false, true, false)).toBe("off");
    expect(liveView("connecting", false, true, true)).toBe("off");
    expect(liveView("connected", false, false, true)).toBe("off");
  });

  it("「この回はスタジオに見せない」は見せ合うコレクションに結び付いた保存済みの作品にだけ出す", () => {
    expect(studioShareItemView(EDITOR)).toMatchObject({
      hidden: false,
      label: "この回はスタジオに見せない",
    });
    expect(
      studioShareItemView({ ...EDITOR, studioShareOff: true })
    ).toMatchObject({ hidden: false, label: "この回もスタジオに見せる" });
    for (const state of [
      { ...EDITOR, studioShared: false },
      { ...EDITOR, saved: false },
      { ...EDITOR, frozen: true },
    ]) {
      expect(studioShareItemView(state).hidden).toBe(true);
    }
  });

  it("状態の 1 行は、自動の回なら見せ合うコレクションの設定で見えていると言う", () => {
    expect(
      liveStatusLine({
        ...EDITOR,
        presence: "connected",
        studioAuto: true,
        viewers: 2,
      })
    ).toMatch(/^作業中を見せ合うコレクションの設定で、.*2 人/);
    // 作者が選んだライブなら段階 1 の文言のまま。
    expect(
      liveStatusLine({
        ...EDITOR,
        presence: "connected",
        live: true,
        studioAuto: false,
      })
    ).toMatch(/^ライブ中 — スタジオの所属者にだけ/);
  });

  it("帯の印は自動の回の文面になる", () => {
    expect(broadcastIndicatorView("connected", null, true, true).label).toMatch(
      /^このスタジオの所属者に見えています/
    );
    expect(
      broadcastIndicatorView("connected", null, true, false).label
    ).toMatch(/^ライブ — スタジオの所属者にだけ/);
  });
});
