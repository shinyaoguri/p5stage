/**
 * 作品が止まらなくなったことの見張り (#586)。時計と表示状態を偽物に差し替え、無限ループに
 * 気付くこと、遅い読み込み・数秒の計算・裏のタブ・端末の休止で早とちりしないこと、尋ね続けない
 * ことを見る。
 */

import { describe, expect, it } from "vitest";

import {
  LOAD_STALLED_AFTER_MS,
  PING_INTERVAL_MS,
  STALLED_AFTER_MS,
  StallWatch,
  type StallClock,
} from "../src/scripts/stall-watch";

/**
 * `alive` の間は、ランナーが `ping` にすぐ答える。固まっている間に届いた分は溜まり、
 * 動き出したとき (`revive`) に答える。
 */
function harness() {
  let now = 0;
  let visible = true;
  let alive = true;
  let unanswered = 0;
  let pings = 0;
  const changes: boolean[] = [];
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextId = 1;

  const clock: StallClock = {
    now: () => now,
    visible: () => visible,
    setTimeout: (run, ms) => {
      timers.set(nextId, { at: now + ms, run });
      return nextId++;
    },
    clearTimeout: (id) => void timers.delete(id as number),
  };
  const watch = new StallWatch({
    clock,
    ping: () => {
      pings += 1;
      if (alive) watch.ponged();
      else unanswered += 1;
    },
    onChange: (stalled) => changes.push(stalled),
  });

  return {
    watch,
    changes,
    pings: () => pings,
    idle: () => timers.size === 0,
    freeze: () => {
      alive = false;
    },
    revive: () => {
      alive = true;
      for (; unanswered > 0; unanswered -= 1) watch.ponged();
    },
    show: (next: boolean) => {
      visible = next;
    },
    advance: (ms: number) => {
      const end = now + ms;
      for (;;) {
        const due = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined || due[1].at > end) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
    },
    /** タイマーが走らないまま時刻だけが進む (端末の休止・本体の手が塞がった)。 */
    sleep: (ms: number) => {
      now += ms;
      for (const timer of timers.values()) timer.at = Math.max(timer.at, now);
    },
  };
}

/** 実行を押してから知らせるまでの、いちばん長い時間。 */
const NOTICE_MS = PING_INTERVAL_MS + STALLED_AFTER_MS;

describe("StallWatch", () => {
  it("実行したまま返事が無くなったら知らせる", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.advance(NOTICE_MS - 1);
    expect(t.changes).toEqual([]);
    t.advance(1);
    expect(t.changes).toEqual([true]);
  });

  it("画面に出るのが遅いだけなら知らせない", () => {
    const t = harness();
    t.watch.ran();
    t.advance(50_000);
    expect(t.changes).toEqual([]);
    t.watch.rendered();
    t.advance(50_000);
    expect(t.changes).toEqual([]);
  });

  it("遅い読み込みの後で無限ループに入っても知らせる", () => {
    const t = harness();
    t.watch.ran();
    t.advance(20_000);
    t.freeze();
    t.advance(NOTICE_MS);
    expect(t.changes).toEqual([true]);
  });

  it("画面に出た直後に無限ループに入っても知らせる", () => {
    const t = harness();
    t.watch.ran();
    t.watch.rendered();
    t.freeze();
    t.advance(NOTICE_MS);
    expect(t.changes).toEqual([true]);
  });

  it("動き出した後で止まらなくなった作品は、次の実行か停止で知らせる", () => {
    for (const press of ["ran", "stopped"] as const) {
      const t = harness();
      t.watch.ran();
      t.watch.rendered();
      t.advance(60_000);
      t.freeze();
      t.advance(60_000);
      expect(t.changes).toEqual([]);
      t.watch[press]();
      t.advance(STALLED_AFTER_MS);
      expect(t.changes, press).toEqual([true]);
    }
  });

  it("数秒の重い計算では知らせない", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.advance(STALLED_AFTER_MS - 1_000);
    t.revive();
    t.watch.rendered();
    t.advance(60_000);
    expect(t.changes).toEqual([]);
  });

  it("実行を押し続けても、知らせは遅れない", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    for (let elapsed = 0; elapsed < NOTICE_MS; elapsed += 1_000) {
      t.advance(1_000);
      t.watch.ran();
    }
    expect(t.changes).toEqual([true]);
  });

  it("固まったままなら次の実行でも知らせを残し、返事があれば取り下げる", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.advance(NOTICE_MS);
    t.watch.ran();
    t.advance(60_000);
    expect(t.changes).toEqual([true]);
    t.revive();
    expect(t.changes).toEqual([true, false]);
  });

  it("画面に出たら取り下げる", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.advance(NOTICE_MS);
    t.watch.rendered();
    expect(t.changes).toEqual([true, false]);
  });

  it("裏のタブでは数えず、見えるようになってから数え直す", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.show(false);
    t.advance(120_000);
    expect(t.changes).toEqual([]);
    t.show(true);
    t.advance(NOTICE_MS);
    expect(t.changes).toEqual([true]);
  });

  it("端末の休止から戻った直後は数え直す", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.advance(PING_INTERVAL_MS);
    t.sleep(3_600_000);
    t.advance(0);
    expect(t.changes).toEqual([]);
    t.revive();
    t.advance(60_000);
    expect(t.changes).toEqual([]);
  });

  it("読み込み直したら、知らせを取り下げて尋ねるのもやめる", () => {
    const t = harness();
    t.watch.ran();
    t.freeze();
    t.advance(NOTICE_MS);
    t.watch.cancel();
    expect(t.changes).toEqual([true, false]);
    expect(t.idle()).toBe(true);
  });

  it("ランナーがつながらなければ、尋ねずに知らせ、つながれば取り下げる", () => {
    const t = harness();
    t.watch.loading();
    t.advance(LOAD_STALLED_AFTER_MS - 1);
    expect(t.changes).toEqual([]);
    t.advance(1);
    expect(t.changes).toEqual([true]);
    expect(t.pings()).toBe(0);
    t.watch.cancel();
    expect(t.changes).toEqual([true, false]);
    expect(t.idle()).toBe(true);
  });

  it("落ち着いたら尋ねない", () => {
    const t = harness();
    t.watch.ran();
    t.watch.rendered();
    t.advance(60_000);
    expect(t.pings()).toBe(2);
    expect(t.idle()).toBe(true);

    t.watch.stopped();
    t.advance(60_000);
    expect(t.pings()).toBe(3);
    expect(t.idle()).toBe(true);
  });

  it("画面に出ないまま終わる実行でも、尋ね続けない", () => {
    const t = harness();
    t.watch.ran();
    t.advance(600_000);
    expect(t.idle()).toBe(true);
    expect(t.pings()).toBeLessThanOrEqual(30);
  });
});
