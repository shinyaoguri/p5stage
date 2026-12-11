/**
 * 閲覧を数えるかどうかの線引き (#201 / ADR 0033 の決定 3)。
 *
 * 約束は 3 つ — 作者本人の閲覧は数えないこと、**見えている状態で数秒動いてから**
 * 1 回だけ送ること、同じタブが同じ日に二度送らないこと。
 */

import { describe, expect, it } from "vitest";

import {
  alreadyViewed,
  isLikelyBot,
  planView,
  viewBeaconPath,
  viewDayKey,
  ViewDwell,
  viewedStorageKey,
} from "../src/lib/sketches/views";

const OWNER = 1;
const VIEWER = 2;
const BROWSER =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const sketch = {
  ownerId: OWNER,
  visibility: "public",
  currentRevision: "abc",
  publishedRevision: "abc",
  liveSince: null,
  gistDeletedAt: null,
} as const;

describe("planView", () => {
  it("未ログインの人・作者でない人の閲覧は数える", () => {
    expect(planView(sketch, null, BROWSER)).toEqual({ kind: "count" });
    expect(planView(sketch, VIEWER, BROWSER)).toEqual({ kind: "count" });
  });

  it("作者本人の閲覧は数えない", () => {
    expect(planView(sketch, OWNER, BROWSER)).toEqual({
      kind: "ignore",
      reason: "own",
    });
  });

  it("無い作品 (tombstone を含む) は not_found", () => {
    expect(planView(null, null, BROWSER)).toEqual({ kind: "not_found" });
    expect(planView(null, OWNER, BROWSER)).toEqual({ kind: "not_found" });
  });

  it("まだ保存されていない作品は数えない", () => {
    expect(
      planView(
        { ...sketch, currentRevision: null, publishedRevision: null },
        VIEWER,
        BROWSER
      )
    ).toEqual({ kind: "ignore", reason: "unsaved" });
  });

  it("最初の編集の回の途中 (顔がまだ無い) の作品は、ライブ中だけ数える (#704)", () => {
    const unsealed = { ...sketch, publishedRevision: null };
    for (const viewer of [null, VIEWER]) {
      expect(planView(unsealed, viewer, BROWSER)).toEqual({
        kind: "ignore",
        reason: "unsaved",
      });
      expect(planView({ ...unsealed, liveSince: 5 }, viewer, BROWSER)).toEqual({
        kind: "count",
      });
    }
  });

  it("限定公開・凍結した作品も、顔があれば数える", () => {
    expect(
      planView({ ...sketch, visibility: "unlisted" }, null, BROWSER)
    ).toEqual({ kind: "count" });
    expect(planView({ ...sketch, gistDeletedAt: 10 }, null, BROWSER)).toEqual({
      kind: "count",
    });
  });

  it("名乗っているクローラと、User-Agent の無い要求は数えない", () => {
    expect(planView(sketch, null, "Googlebot/2.1")).toEqual({
      kind: "ignore",
      reason: "bot",
    });
    expect(planView(sketch, null, null)).toEqual({
      kind: "ignore",
      reason: "bot",
    });
  });
});

describe("isLikelyBot", () => {
  it("ふつうのブラウザはクローラではない", () => {
    expect(isLikelyBot(BROWSER)).toBe(false);
    expect(isLikelyBot("curl/8.7.1")).toBe(false);
  });

  it("名乗っているものを落とす (大文字小文字は問わない)", () => {
    expect(
      isLikelyBot(
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
      )
    ).toBe(true);
    expect(isLikelyBot("Mozilla/5.0 (compatible; bingbot/2.0)")).toBe(true);
    expect(isLikelyBot("Mozilla/5.0 HeadlessChrome/141.0.0.0")).toBe(true);
    expect(isLikelyBot("SomeSpider/1.0")).toBe(true);
    expect(isLikelyBot("my-crawler")).toBe(true);
  });

  it("空・空白だけの User-Agent も数えない", () => {
    expect(isLikelyBot(null)).toBe(true);
    expect(isLikelyBot("")).toBe(true);
    expect(isLikelyBot("   ")).toBe(true);
  });
});

describe("viewDayKey", () => {
  it("JST の日付で切る (UTC の 15 時が変わり目)", () => {
    expect(viewDayKey(Date.parse("2026-12-03T14:59:59.999Z"))).toBe(
      "2026-12-03"
    );
    expect(viewDayKey(Date.parse("2026-12-03T15:00:00.000Z"))).toBe(
      "2026-12-04"
    );
  });
});

describe("alreadyViewed", () => {
  it("今日の日付が残っていれば送らない", () => {
    expect(alreadyViewed("2026-12-04", "2026-12-04")).toBe(true);
  });

  it("何も残っていない・別の日が残っているなら送る", () => {
    expect(alreadyViewed(null, "2026-12-04")).toBe(false);
    expect(alreadyViewed("2026-12-03", "2026-12-04")).toBe(false);
    expect(alreadyViewed("", "2026-12-04")).toBe(false);
  });
});

describe("送り先と置き場", () => {
  it("作品ごとに分かれる", () => {
    expect(viewBeaconPath("E2EPublicSketch0")).toBe(
      "/api/sketches/E2EPublicSketch0/view"
    );
    expect(viewedStorageKey("E2EPublicSketch0")).not.toBe(
      viewedStorageKey("E2EUnlistedSkt01")
    );
  });
});

/** 手で進める時計。`ViewDwell` に `setTimeout` の代わりに渡す。 */
function fakeClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    schedule(fn: () => void, ms: number): () => void {
      const id = (nextId += 1);
      timers.set(id, { at: now + ms, fn });
      return () => timers.delete(id);
    },
    advance(ms: number): void {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.fn();
      }
    },
    pending: () => timers.size,
  };
}

const DWELL = 5000;

function dwell(visible = true) {
  const clock = fakeClock();
  let sent = 0;
  const tracker = new ViewDwell({
    dwellMs: DWELL,
    visible,
    schedule: clock.schedule,
    send: () => {
      sent += 1;
    },
  });
  return { clock, tracker, sent: () => sent };
}

describe("ViewDwell", () => {
  it("画面に出てから見えている状態で数秒経ち、数えてよい相手なら 1 回送る", () => {
    const { clock, tracker, sent } = dwell();
    tracker.rendered();
    tracker.allow();

    clock.advance(DWELL - 1);
    expect(sent()).toBe(0);
    clock.advance(1);
    expect(sent()).toBe(1);
  });

  it("画面に出る前は、いくら待っても送らない", () => {
    const { clock, tracker, sent } = dwell();
    tracker.allow();
    clock.advance(DWELL * 10);
    expect(sent()).toBe(0);
    expect(clock.pending()).toBe(0);
  });

  it("数えてよい相手だと分かるまで送らない (作者本人は allow されない)", () => {
    const { clock, tracker, sent } = dwell();
    tracker.rendered();
    clock.advance(DWELL * 10);
    expect(sent()).toBe(0);
  });

  it("数秒経った後で数えてよいと分かったら、その時点で送る", () => {
    const { clock, tracker, sent } = dwell();
    tracker.rendered();
    clock.advance(DWELL);
    expect(sent()).toBe(0);

    tracker.allow();
    expect(sent()).toBe(1);
  });

  it("裏のタブで開いただけでは送らず、見えてから数え始める", () => {
    const { clock, tracker, sent } = dwell(false);
    tracker.rendered();
    tracker.allow();
    clock.advance(DWELL * 10);
    expect(sent()).toBe(0);

    tracker.setVisible(true);
    clock.advance(DWELL - 1);
    expect(sent()).toBe(0);
    clock.advance(1);
    expect(sent()).toBe(1);
  });

  it("途中で裏へ回ったら数え直す (続けて見えていた時間で測る)", () => {
    const { clock, tracker, sent } = dwell();
    tracker.rendered();
    tracker.allow();

    clock.advance(DWELL - 1);
    tracker.setVisible(false);
    clock.advance(DWELL * 10);
    expect(sent()).toBe(0);

    tracker.setVisible(true);
    clock.advance(DWELL - 1);
    expect(sent()).toBe(0);
    clock.advance(1);
    expect(sent()).toBe(1);
  });

  it("送るのは 1 回だけ (追従の再描画・見え方の変化・二度目の allow で増えない)", () => {
    const { clock, tracker, sent } = dwell();
    tracker.rendered();
    tracker.allow();
    clock.advance(DWELL);
    expect(sent()).toBe(1);

    tracker.rendered();
    tracker.allow();
    tracker.setVisible(false);
    tracker.setVisible(true);
    clock.advance(DWELL * 10);
    expect(sent()).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  it("追従の再描画で数え直さない (最初に出た時点から測る)", () => {
    const { clock, tracker, sent } = dwell();
    tracker.rendered();
    tracker.allow();
    clock.advance(DWELL - 1);

    tracker.rendered();
    clock.advance(1);
    expect(sent()).toBe(1);
  });
});
