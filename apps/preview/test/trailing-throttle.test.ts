import { describe, expect, it } from "vitest";

import { trailingThrottle } from "../client/src/trailing-throttle";

/** 手で進める時計。予約は時刻順に、進めた分だけ実行する。 */
function fakeClock() {
  let now = 1_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    clock: {
      now: () => now,
      setTimeout(callback: () => void, ms: number) {
        const id = nextId++;
        timers.set(id, { at: now + ms, callback });
        return id;
      },
      clearTimeout(handle: unknown) {
        timers.delete(handle as number);
      },
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= until)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = until;
    },
    pending: () => timers.size,
  };
}

describe("trailingThrottle", () => {
  it("最初の呼び出しはすぐ実行する", () => {
    const { clock } = fakeClock();
    let runs = 0;
    const call = trailingThrottle(() => (runs += 1), 500, clock);
    call();
    expect(runs).toBe(1);
  });

  it("間隔の内の呼び出しはまとめ、間隔が明けたら最後の 1 回を実行する", () => {
    const { clock, advance } = fakeClock();
    let runs = 0;
    const call = trailingThrottle(() => (runs += 1), 500, clock);
    call();
    advance(100);
    call();
    advance(100);
    call();
    expect(runs).toBe(1);

    // 最初の実行から 500ms (最後の呼び出しから 300ms) で後端が走る。
    advance(299);
    expect(runs).toBe(1);
    advance(1);
    expect(runs).toBe(2);

    // その後は何も来なければ走らない。
    advance(5_000);
    expect(runs).toBe(2);
  });

  it("1 回だけ来た呼び出しが間隔の内でも落とさない (札から作品へ移って止めたとき — #527)", () => {
    const { clock, advance } = fakeClock();
    let runs = 0;
    const call = trailingThrottle(() => (runs += 1), 500, clock);
    call();
    advance(200);
    call();
    advance(500);
    expect(runs).toBe(2);
  });

  it("間隔が明けてから来た呼び出しはすぐ実行し、残った予約は捨てる", () => {
    const { clock, advance, pending } = fakeClock();
    let runs = 0;
    const call = trailingThrottle(() => (runs += 1), 500, clock);
    call();
    advance(100);
    call(); // 後端を予約する (600 に走る)
    expect(pending()).toBe(1);

    // 予約の実行より先に、間隔の明けた呼び出しが来た (時計だけ進めて予約は走らせない)。
    clock.now = () => 1_700;
    call();
    expect(runs).toBe(2);
    expect(pending()).toBe(0);
  });

  it("どれだけ続けて呼んでも、間隔に 1 回を超えない", () => {
    const { clock, advance } = fakeClock();
    const times: number[] = [];
    const call = trailingThrottle(() => times.push(clock.now()), 500, clock);
    for (let i = 0; i < 100; i += 1) {
      call();
      advance(20);
    }
    advance(1_000);
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(500);
    }
    expect(times.length).toBeGreaterThanOrEqual(4);
  });
});
