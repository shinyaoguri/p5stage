/**
 * コレクションのページの大きく見る枠で、作品を順に替える (#920 / ADR 0140 決定 7) の時間の扱い。
 *
 * - 回し始めてから間隔が経つと次へ進み、続けて回る
 * - 一時停止の間は進まない。再開したら、その作品から数え直す
 * - 作品が替わったら (手動の前 / 次も)、その作品から数え直す (ADR 0137 決定 2 — 手動を優先)
 * - 間隔を替えたら、新しい間隔で数え直す
 * - 画面に出ていない間は数えない。戻ったら数え直す
 * - 閉じたら止める
 * - 既定の間隔は 20 秒。設定された値があればそれを既定にし、選択肢に無ければ足す
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ROTATION_INTERVAL_SECONDS,
  parseRotationInterval,
  rotationIntervalChoices,
  rotationIntervalDefault,
  rotationIntervalLabel,
  RotationTimer,
  type RotationState,
} from "../src/lib/studios/collection-rotation";

const INTERVAL_MS = 20_000;

/** 進めた回数と、状態の移り変わりを記録するタイマー。 */
function rotation(intervalMs = INTERVAL_MS): {
  timer: RotationTimer;
  advanced: () => number;
  states: RotationState[];
} {
  let count = 0;
  const states: RotationState[] = [];
  const timer = new RotationTimer({
    intervalMs,
    advance: () => {
      count += 1;
    },
    onState: (state) => states.push(state),
  });
  return { timer, advanced: () => count, states };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RotationTimer", () => {
  it("押すまでは回さない", () => {
    const { timer, advanced } = rotation();
    expect(timer.state).toBe("off");
    vi.advanceTimersByTime(INTERVAL_MS * 5);
    expect(advanced()).toBe(0);
  });

  it("回し始めると、間隔ごとに次へ進む", () => {
    const { timer, advanced, states } = rotation();
    timer.start();
    expect(states).toEqual(["running"]);
    vi.advanceTimersByTime(INTERVAL_MS - 1);
    expect(advanced()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(advanced()).toBe(1);
    vi.advanceTimersByTime(INTERVAL_MS * 2);
    expect(advanced()).toBe(3);
  });

  it("進めた先で数え直されても、二重には数えない", () => {
    let count = 0;
    const timer: RotationTimer = new RotationTimer({
      intervalMs: INTERVAL_MS,
      advance: () => {
        count += 1;
        // 枠の onShow から呼ばれるのと同じ。
        timer.restart();
      },
    });
    timer.start();
    vi.advanceTimersByTime(INTERVAL_MS * 3);
    expect(count).toBe(3);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("一時停止の間は進まず、再開したらその作品から数え直す", () => {
    const { timer, advanced, states } = rotation();
    timer.start();
    vi.advanceTimersByTime(INTERVAL_MS / 2);
    timer.toggle();
    expect(timer.state).toBe("paused");
    vi.advanceTimersByTime(INTERVAL_MS * 3);
    expect(advanced()).toBe(0);

    timer.toggle();
    expect(timer.state).toBe("running");
    // 止める前に数えた分は持ち越さない。
    vi.advanceTimersByTime(INTERVAL_MS / 2);
    expect(advanced()).toBe(0);
    vi.advanceTimersByTime(INTERVAL_MS / 2);
    expect(advanced()).toBe(1);
    expect(states).toEqual(["running", "paused", "running"]);
  });

  it("作品が替わったら (手動の前 / 次も)、その作品から数え直す", () => {
    const { timer, advanced } = rotation();
    timer.start();
    vi.advanceTimersByTime(INTERVAL_MS - 1000);
    timer.restart();
    vi.advanceTimersByTime(INTERVAL_MS - 1);
    expect(advanced()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(advanced()).toBe(1);
  });

  it("回していなければ、作品が替わっても回し始めない", () => {
    const { timer, advanced } = rotation();
    timer.restart();
    vi.advanceTimersByTime(INTERVAL_MS * 2);
    expect(advanced()).toBe(0);
    timer.start();
    timer.pause();
    timer.restart();
    vi.advanceTimersByTime(INTERVAL_MS * 2);
    expect(advanced()).toBe(0);
  });

  it("間隔を替えたら、新しい間隔で今の作品から数え直す", () => {
    const { timer, advanced } = rotation();
    timer.start();
    vi.advanceTimersByTime(15_000);
    timer.setIntervalMs(10_000);
    expect(timer.intervalMs).toBe(10_000);
    vi.advanceTimersByTime(9_999);
    expect(advanced()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(advanced()).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(advanced()).toBe(2);
  });

  it("止めている間に間隔を替えても回し始めない", () => {
    const { timer, advanced } = rotation();
    timer.setIntervalMs(10_000);
    vi.advanceTimersByTime(60_000);
    expect(advanced()).toBe(0);
    expect(timer.state).toBe("off");
  });

  it("画面に出ていない間は数えず、戻ったら数え直す", () => {
    const { timer, advanced } = rotation();
    timer.start();
    vi.advanceTimersByTime(INTERVAL_MS - 1000);
    timer.suspend();
    vi.advanceTimersByTime(INTERVAL_MS * 10);
    expect(advanced()).toBe(0);
    // 状態は回しているまま (戻ったら続ける)。
    expect(timer.state).toBe("running");

    timer.resume();
    vi.advanceTimersByTime(INTERVAL_MS - 1);
    expect(advanced()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(advanced()).toBe(1);
  });

  it("裏に回している間に回し始めても、戻るまでは数えない", () => {
    const { timer, advanced } = rotation();
    timer.suspend();
    timer.start();
    vi.advanceTimersByTime(INTERVAL_MS * 3);
    expect(advanced()).toBe(0);
    timer.resume();
    vi.advanceTimersByTime(INTERVAL_MS);
    expect(advanced()).toBe(1);
  });

  it("閉じたら止め、次は押すまで回さない", () => {
    const { timer, advanced, states } = rotation();
    timer.start();
    timer.stop();
    expect(timer.state).toBe("off");
    vi.advanceTimersByTime(INTERVAL_MS * 3);
    expect(advanced()).toBe(0);
    timer.restart();
    vi.advanceTimersByTime(INTERVAL_MS * 3);
    expect(advanced()).toBe(0);
    expect(states).toEqual(["running", "off"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("間隔の選択肢", () => {
  it("既定は 20 秒。設定された正の整数があればそれを既定にする", () => {
    expect(DEFAULT_ROTATION_INTERVAL_SECONDS).toBe(20);
    expect(rotationIntervalDefault(undefined)).toBe(20);
    expect(rotationIntervalDefault(null)).toBe(20);
    expect(rotationIntervalDefault(30)).toBe(30);
    expect(rotationIntervalDefault(45)).toBe(45);
    expect(rotationIntervalDefault(0)).toBe(20);
    expect(rotationIntervalDefault(-10)).toBe(20);
    expect(rotationIntervalDefault(2.5)).toBe(20);
    expect(rotationIntervalDefault(Number.NaN)).toBe(20);
  });

  it("10 / 20 / 30 / 60 秒から選ぶ。既定が選択肢に無ければ短い順に足す", () => {
    expect(rotationIntervalChoices(20)).toEqual([10, 20, 30, 60]);
    expect(rotationIntervalChoices(45)).toEqual([10, 20, 30, 45, 60]);
    expect(rotationIntervalLabel(20)).toBe("20 秒ごと");
  });

  it("選択肢の値は正の整数の秒だけを読む", () => {
    expect(parseRotationInterval("10")).toBe(10);
    expect(parseRotationInterval("60")).toBe(60);
    expect(parseRotationInterval("0")).toBeNull();
    expect(parseRotationInterval("")).toBeNull();
    expect(parseRotationInterval("-5")).toBeNull();
    expect(parseRotationInterval("1.5")).toBeNull();
    expect(parseRotationInterval("20s")).toBeNull();
  });
});
