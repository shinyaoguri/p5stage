/**
 * エディタから作者として繋ぐ段取り (#205 / ADR 0037)。
 *
 * ここで見るのは、壊れても**黙ってライブ中にならない / 終わらない**判断。
 *
 * - 繋ぐ (在席する) のは保存済みの作品を、凍結していない状態で開いているとき。公開範囲は
 *   問わない (#691 / ADR 0108)
 * - **繋いだだけではライブにしない。** 作者が選んだときだけ選択を送り、繋ぎ直したら送り直す
 * - 断られたら (在席できない作品・混雑) 繋ぎ直さない。失効で切られたら繋ぎ直す
 * - 生存確認を送り続ける (途絶えるとサーバがライブを終える)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LIVE_BUSY_CODE,
  LIVE_ENDED_CODE,
  LIVE_PING,
  LIVE_PONG,
  LIVE_STALE_CODE,
  broadcastNotice,
  editorNotice,
  followNotice,
  liveFrameRequest,
  liveRequest,
  reactionNotice,
  reactionsNotice,
  releaseNotice,
  revisionNotice,
} from "../src/lib/live/message";
import { PRESENCE_PING_SECONDS } from "../src/lib/live/presence";
import {
  AuthorPresence,
  authorLiveUrl,
  canStartLive,
  liveScopeOf,
  liveView,
  readLiveWish,
  writeLiveWish,
  pingIntervalFrom,
  presenceTarget,
  type AuthorPresenceState,
  type BroadcastState,
} from "../src/scripts/sketch/author-presence";

const SKETCH_ID = "E2EPublicSketch0";
const OTHER_ID = "E2EAssetSketch01";
const ORIGIN = "https://p5stage.test";
const PING_MS = 1_000;

/** 制御できる WebSocket (`live-client.test.ts` と同じ形)。 */
class FakeSocket {
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];

  readyState = 0;
  closed = false;
  readonly sent: string[] = [];
  readonly #listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, handler: (event: never) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(handler as (event: unknown) => void);
    this.#listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.#emit("open", {});
  }

  drop(code = 1006): void {
    this.readyState = 3;
    this.#emit("close", { code });
  }

  receive(data: unknown): void {
    this.#emit("message", { data });
  }

  #emit(type: string, event: unknown): void {
    for (const handler of this.#listeners.get(type) ?? []) handler(event);
  }
}

/** 表示と非表示を切り替えられるページ。 */
const page = Object.assign(new EventTarget(), { hidden: false });
const setHidden = (hidden: boolean) => {
  page.hidden = hidden;
  page.dispatchEvent(new Event("visibilitychange"));
};

function socket(): FakeSocket {
  const last = FakeSocket.instances.at(-1);
  if (last === undefined) throw new Error("接続が作られていません");
  return last;
}

function start(): {
  presence: AuthorPresence;
  states: AuthorPresenceState[];
  viewers: (number | null)[];
} {
  const states: AuthorPresenceState[] = [];
  const viewers: (number | null)[] = [];
  const presence = new AuthorPresence({
    pingIntervalMs: PING_MS,
    onState: (state) => states.push(state),
    onViewers: (count) => viewers.push(count),
  });
  return { presence, states, viewers };
}

beforeEach(() => {
  FakeSocket.instances = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("window", { location: { origin: ORIGIN } });
  vi.stubGlobal("document", page);
  page.hidden = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("繋ぐ作品", () => {
  const opened: BroadcastState = {
    sketchId: SKETCH_ID,
    saved: true,
    visibility: "public",
    frozen: false,
    studioTied: false,
    studioShared: false,
  };

  it("保存済みの公開作品を開いているときは繋ぐ", () => {
    expect(presenceTarget(opened)).toBe(SKETCH_ID);
  });

  it("限定公開でも繋ぐ (在席は公開範囲を問わない — #691)", () => {
    expect(presenceTarget({ ...opened, visibility: "unlisted" })).toBe(
      SKETCH_ID
    );
  });

  it("まだ保存していない (器はあっても Gist が無い) 作品は繋がない", () => {
    expect(presenceTarget({ ...opened, saved: false })).toBeNull();
  });

  it("凍結した作品は繋がない", () => {
    expect(presenceTarget({ ...opened, frozen: true })).toBeNull();
  });

  it("器の無い新しいスケッチは繋がない", () => {
    expect(presenceTarget({ ...opened, sketchId: null })).toBeNull();
  });

  it("ライブを始められるのは保存済み・凍結していない公開作品だけ", () => {
    expect(canStartLive(opened)).toBe(true);
    expect(canStartLive({ ...opened, visibility: "unlisted" })).toBe(false);
    expect(canStartLive({ ...opened, saved: false })).toBe(false);
    expect(canStartLive({ ...opened, frozen: true })).toBe(false);
    expect(canStartLive({ ...opened, sketchId: null })).toBe(false);
  });

  it("スタジオに結び付いた限定公開の作品も始められる (#858)", () => {
    const tied = {
      ...opened,
      visibility: "unlisted",
      studioTied: true,
    } as const;
    expect(canStartLive(tied)).toBe(true);
    expect(canStartLive({ ...tied, frozen: true })).toBe(false);
    expect(canStartLive({ ...tied, saved: false })).toBe(false);
    // 向きは公開範囲で決まる。
    expect(liveScopeOf(tied)).toBe("studio");
    expect(liveScopeOf(opened)).toBe("public");
  });
});

describe("ライブの選択をタブに覚える (#858)", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      location: { origin: ORIGIN },
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
  });

  it("向きと一緒に覚え、消せる", () => {
    expect(readLiveWish(SKETCH_ID)).toBeNull();
    writeLiveWish(SKETCH_ID, "studio");
    expect(readLiveWish(SKETCH_ID)).toBe("studio");
    writeLiveWish(SKETCH_ID, "public");
    expect(readLiveWish(SKETCH_ID)).toBe("public");
    writeLiveWish(SKETCH_ID, null);
    expect(readLiveWish(SKETCH_ID)).toBeNull();
  });

  it('向きの欄ができる前の値 ("1") は外へのライブとして読む', () => {
    window.sessionStorage.setItem(`p5stage:live:${SKETCH_ID}`, "1");
    expect(readLiveWish(SKETCH_ID)).toBe("public");
  });
});

describe("ライブの状態の見え方 (#691)", () => {
  it("ライブを選んでいなければ、繋がっていても off", () => {
    expect(liveView("connected", false, false)).toBe("off");
    expect(liveView("connected", false, true)).toBe("off");
    expect(liveView("connecting", false, false)).toBe("off");
  });

  it("選んで繋がっていて、サーバがライブ中と答えたら connected", () => {
    expect(liveView("connected", true, true)).toBe("connected");
  });

  it("選んで繋がっているが、まだ答えが無い間は connecting", () => {
    expect(liveView("connected", true, false)).toBe("connecting");
  });

  it("選んでいて繋がっていなければ、接続の状態をそのまま出す", () => {
    expect(liveView("connecting", true, false)).toBe("connecting");
    expect(liveView("refused", true, false)).toBe("refused");
    expect(liveView("off", true, false)).toBe("off");
  });
});

describe("タブが隠れたことを自分の Cast へ伝える (#873)", () => {
  it("尋ねられている間だけ送る", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    setHidden(true);
    expect(socket().sent).toEqual([]);

    socket().receive(followNotice(true));
    setHidden(false);
    socket().receive(followNotice(false));
    setHidden(true);
    expect(socket().sent).toEqual([editorNotice(true), editorNotice(false)]);

    // つなぎ直した先が古い版なら、尋ねてこないので送らない。
    socket().receive(followNotice(true));
    socket().drop();
    vi.advanceTimersByTime(60_000);
    socket().open();
    setHidden(false);
    expect(socket().sent).toEqual([]);
    presence.dispose();
  });
});

describe("ライブの選択を送る (#691)", () => {
  it("繋いだだけでは何も送らない (ライブにならない)", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    expect(socket().sent).toEqual([]);
  });

  it("繋がっていればすぐ送り、同じ値はもう一度送らない", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    presence.setLive(true);
    presence.setLive(true);
    presence.setLive(false);
    expect(socket().sent).toEqual([liveRequest(true), liveRequest(false)]);
  });

  it("繋がる前に選んだら、繋がった時点で送る", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    presence.setLive(true);
    expect(socket().sent).toEqual([]);
    socket().open();
    expect(socket().sent).toEqual([liveRequest(true)]);
  });

  it("切れて繋ぎ直したら送り直す (サーバは接続ごとに覚える)", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    presence.setLive(true);
    const first = socket();
    first.drop(LIVE_STALE_CODE);
    vi.runOnlyPendingTimers();
    expect(socket()).not.toBe(first);
    socket().open();
    expect(socket().sent).toEqual([liveRequest(true)]);
  });

  it("向きを一緒に送り、向きが変われば送り直す (#858)", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    presence.setLive(true, "studio");
    presence.setLive(true, "studio");
    presence.setLive(true, "public");
    expect(socket().sent).toEqual([
      liveRequest(true, "studio"),
      liveRequest(true, "public"),
    ]);
  });

  it("繋ぎ直したらスタジオ向きのまま送り直す (#858)", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    presence.setLive(true, "studio");
    socket().open();
    expect(socket().sent).toEqual([liveRequest(true, "studio")]);
  });

  it("別の作品へ移ったら選択を持ち越さない", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    presence.setLive(true);
    presence.setTarget(OTHER_ID);
    socket().open();
    expect(socket().sent).toEqual([]);
  });

  it("ライブ中かの知らせを伝え、切れたら false にする", () => {
    const live: boolean[] = [];
    const presence = new AuthorPresence({
      pingIntervalMs: PING_MS,
      onLive: (value) => live.push(value),
    });
    presence.setTarget(SKETCH_ID);
    socket().open();
    socket().receive(broadcastNotice(true, 0));
    socket().receive(broadcastNotice(false));
    socket().drop();
    expect(live).toEqual([false, true, false, false]);
  });
});

describe("URL と間隔", () => {
  it("作者用のエンドポイントは同じオリジンの ws / wss", () => {
    expect(authorLiveUrl("https://p5stage.org", SKETCH_ID)).toBe(
      `wss://p5stage.org/api/sketches/${SKETCH_ID}/live/author`
    );
    expect(authorLiveUrl("http://localhost:8790", "a/b")).toBe(
      "ws://localhost:8790/api/sketches/a%2Fb/live/author"
    );
  });

  it("ページの属性から生存確認の間隔を読む", () => {
    expect(pingIntervalFrom("2000")).toBe(2_000);
  });

  it.each([[undefined], [""], ["0"], ["-5"], ["abc"]])(
    "読めない値 (%j) は既定 (0 を渡すと送り続けてしまう)",
    (value) => {
      expect(pingIntervalFrom(value)).toBe(PRESENCE_PING_SECONDS * 1000);
    }
  );
});

describe("接続を保つ", () => {
  it("繋ぐと connected になり、間隔ごとに生存確認を送る", () => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    expect(socket().url).toBe(
      `wss://p5stage.test/api/sketches/${SKETCH_ID}/live/author`
    );

    socket().open();
    expect(states).toEqual(["connecting", "connected"]);

    vi.advanceTimersByTime(PING_MS * 3);
    expect(socket().sent).toEqual([LIVE_PING, LIVE_PING, LIVE_PING]);
  });

  it("同じ作品をもう一度渡しても繋ぎ直さない (保存のたびに呼ばれる)", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    presence.setTarget(SKETCH_ID);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(socket().closed).toBe(false);
  });

  it("最初に null を渡しても off を知らせる (限定公開の作品を開いた・保存した)", () => {
    // 初めの対象も null なので「同じ値」として黙ると、状態が一度も出ない。
    // エディタは何も知らないまま (`data-broadcast` が空のまま) になる。
    const { presence, states } = start();
    presence.setTarget(null);
    expect(states).toEqual(["off"]);
    expect(FakeSocket.instances).toHaveLength(0);

    // 2 回目からは同じ値なら黙る (保存のたびに呼ばれる)。
    presence.setTarget(null);
    expect(states).toEqual(["off"]);
  });

  it("null を渡すと切り、生存確認も止める (限定公開へ変えた)", () => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    const first = socket();
    first.open();

    presence.setTarget(null);
    expect(first.closed).toBe(true);
    expect(states.at(-1)).toBe("off");

    vi.advanceTimersByTime(PING_MS * 3);
    expect(first.sent).toHaveLength(0);
  });

  it("別の作品に替わったら古い接続を閉じて繋ぎ直す", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    const first = socket();
    first.open();

    presence.setTarget(OTHER_ID);
    expect(first.closed).toBe(true);
    expect(socket().url).toContain(OTHER_ID);
  });

  it("閉じた古い接続の知らせは、新しい接続の状態を乱さない", () => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    const first = socket();
    presence.setTarget(OTHER_ID);
    socket().open();

    first.drop(LIVE_ENDED_CODE);
    expect(states.at(-1)).toBe("connected");
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("dispose で切る (ページを離れる)", () => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    presence.dispose();
    expect(socket().closed).toBe(true);
    expect(states.at(-1)).toBe("off");
  });
});

describe("切れたとき", () => {
  it.each([
    ["ライブにできない作品", LIVE_ENDED_CODE],
    ["混雑", LIVE_BUSY_CODE],
  ])("%s で断られたら繋ぎ直さない", (_label, code) => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    socket().drop(code);

    expect(states.at(-1)).toBe("refused");
    vi.advanceTimersByTime(10 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it.each([
    ["生存確認の途絶で切られた", LIVE_STALE_CODE],
    ["回線の瞬断", 1006],
    ["サーバ側の入れ替え", 1001],
  ])("%s なら繋ぎ直す", (_label, code) => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    socket().drop(code);

    expect(states.at(-1)).toBe("connecting");
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
    socket().open();
    expect(states.at(-1)).toBe("connected");
  });

  it("切れた接続には生存確認を送らない", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    const first = socket();
    first.open();
    first.drop(1006);

    vi.advanceTimersByTime(PING_MS * 3);
    expect(first.sent).toHaveLength(0);
  });

  it("断られた後でも、作品の状態が変われば繋ぎにいく (限定公開 → 公開)", () => {
    const { presence, states } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    socket().drop(LIVE_ENDED_CODE);

    presence.setTarget(null);
    presence.setTarget(SKETCH_ID);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(states.at(-1)).toBe("connecting");
  });
});

describe("閲覧者の数 (#205 第 4 段)", () => {
  it("ライブ中の知らせから数を伝える (0 も数)", () => {
    const { presence, viewers } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    viewers.length = 0;

    socket().receive(broadcastNotice(true, 2));
    socket().receive(broadcastNotice(true, 0));
    expect(viewers).toEqual([2, 0]);
  });

  it("版の知らせ・生存確認の応答・壊れた値は数に回さない", () => {
    const { presence, viewers } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    viewers.length = 0;

    socket().receive(
      revisionNotice("e2e1111111111111111111111111111111111111")
    );
    socket().receive(LIVE_PONG);
    socket().receive("{");
    expect(viewers).toEqual([]);
  });

  it("切れたら数を消す (繋がっていない間の数は古い)", () => {
    const { presence, viewers } = start();
    presence.setTarget(SKETCH_ID);
    socket().open();
    socket().receive(broadcastNotice(true, 3));

    socket().drop(1006);
    expect(viewers.at(-1)).toBeNull();
  });

  it("切り替えた後に古い接続から届いた数は捨てる", () => {
    const { presence, viewers } = start();
    presence.setTarget(SKETCH_ID);
    const first = socket();
    first.open();
    presence.setTarget(OTHER_ID);
    socket().open();
    viewers.length = 0;

    first.receive(broadcastNotice(true, 9));
    expect(viewers).toEqual([]);
  });
});

describe("リアクション (#206)", () => {
  it("受け付けの設定と届いたリアクションを伝える。古い接続からの分は捨てる", () => {
    const settings: boolean[] = [];
    const received: string[] = [];
    const presence = new AuthorPresence({
      pingIntervalMs: PING_MS,
      onReactionsSetting: (enabled) => settings.push(enabled),
      onReaction: (reaction) =>
        received.push(`${reaction.from.login}:${reaction.kind}`),
    });
    presence.setTarget(SKETCH_ID);
    const first = socket();
    first.open();
    first.receive(reactionsNotice(true, false));
    first.receive(reactionNotice("wow", { login: "viewer", avatarUrl: null }));
    expect(settings).toEqual([true]);
    expect(received).toEqual(["viewer:wow"]);

    presence.setTarget(OTHER_ID);
    socket().open();
    first.receive(reactionsNotice(false, false));
    first.receive(reactionNotice("clap", { login: "late", avatarUrl: null }));
    expect(settings).toEqual([true]);
    expect(received).toEqual(["viewer:wow"]);
  });
});

describe("作業中の画像を止める (#919)", () => {
  it("繋がっていれば送り、繋ぎ直しでは宛先に載せる", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    expect(socket().url).not.toContain("liveFrame");
    socket().open();
    presence.setLiveFrameOff(true);
    presence.setLiveFrameOff(true);
    expect(
      socket().sent.filter((data) => data === liveFrameRequest(true))
    ).toHaveLength(1);

    presence.setTarget(null);
    presence.setTarget(SKETCH_ID);
    expect(socket().url).toContain("liveFrame=off");
    expect(socket().url).not.toContain("studioShare");
  });

  it("繋いでいる間に変えた分は、繋がったときに送る", () => {
    const { presence } = start();
    presence.setTarget(SKETCH_ID);
    presence.setLiveFrameOff(true);
    expect(socket().sent).toEqual([]);
    socket().open();
    expect(socket().sent).toContain(liveFrameRequest(true));
  });
});

describe("公開の段階の知らせ (#1182)", () => {
  it("繋ぎ始めは許されているものとして始まり、知らせで狭まり、繋ぎ直すと戻る", () => {
    const released: [boolean, boolean][] = [];
    const presence = new AuthorPresence({
      pingIntervalMs: PING_MS,
      onRelease: (live, studio) => released.push([live, studio]),
    });
    presence.setTarget(SKETCH_ID);
    socket().open();
    expect(released).toEqual([[true, true]]);
    socket().receive(releaseNotice(false, false));
    socket().receive(releaseNotice(true, false));
    expect(released.slice(1)).toEqual([
      [false, false],
      [true, false],
    ]);

    // 段階が開いた後の接続には知らせが来ないので、前の接続の答えを持ち越さない。
    socket().drop();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(released.at(-1)).toEqual([true, true]);
  });
});
