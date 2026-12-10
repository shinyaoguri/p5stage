/**
 * 作品ページの版と反応の札を、手を動かした時だけ出す (#505 / ADR 0079 決定 4)。
 *
 * 見るのは時間の判断 (`CardsPresence`) と、動き・キーの判定。DOM に繋ぐ部分 (札の
 * 属性・ランナーからの知らせ・タッチ) は E2E (e2e/sketch-cards.spec.ts) が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CARDS_IDLE_MS,
  CardsPresence,
  pointerMoved,
  wakesCards,
} from "../src/scripts/sketch/sketch-cards";

const IDLE = 1000;

function presence(pinned = () => false) {
  const renders: boolean[] = [];
  const cards = new CardsPresence({
    idleMs: IDLE,
    render: (shown) => renders.push(shown),
    isPinned: pinned,
  });
  return { cards, renders };
}

describe("CardsPresence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("開いた時点では出し、何も無ければ消す", () => {
    const { cards, renders } = presence();
    expect(cards.shown).toBe(true);
    expect(renders).toEqual([true]);

    vi.advanceTimersByTime(IDLE - 1);
    expect(cards.shown).toBe(true);

    vi.advanceTimersByTime(1);
    expect(cards.shown).toBe(false);
    expect(renders).toEqual([true, false]);
  });

  it("手が動くと出し、消すまでの時間を数え直す", () => {
    const { cards, renders } = presence();
    vi.advanceTimersByTime(IDLE);
    expect(cards.shown).toBe(false);

    cards.wake();
    expect(cards.shown).toBe(true);
    expect(renders).toEqual([true, false, true]);

    // 動かし続けている間は消えない。
    vi.advanceTimersByTime(IDLE - 100);
    cards.wake();
    vi.advanceTimersByTime(IDLE - 100);
    expect(cards.shown).toBe(true);

    vi.advanceTimersByTime(100);
    expect(cards.shown).toBe(false);
  });

  it("出ている間に動いても描き直さない", () => {
    const { cards, renders } = presence();
    cards.wake();
    cards.wake();
    expect(renders).toEqual([true]);
  });

  it("消してはいけない間 (乗っている・操作している・掴んでいる) は消さず、離れたら消す", () => {
    let pinned = true;
    const { cards } = presence(() => pinned);

    vi.advanceTimersByTime(IDLE * 3);
    expect(cards.shown).toBe(true);

    pinned = false;
    vi.advanceTimersByTime(IDLE);
    expect(cards.shown).toBe(false);
  });

  it("dispose で数えるのをやめ、出した状態に戻す", () => {
    const { cards, renders } = presence();
    vi.advanceTimersByTime(IDLE);
    cards.dispose();
    expect(cards.shown).toBe(true);
    expect(renders.at(-1)).toBe(true);

    vi.advanceTimersByTime(IDLE * 2);
    expect(cards.shown).toBe(true);
  });

  it("消すまでの時間は、ランナーの知らせの間隔より十分長い", async () => {
    // 作品の上で動かし続けている間に、知らせの合間で札が消えないこと。
    const { ACTIVITY_INTERVAL_MS } = await import("@p5stage/shared");
    expect(CARDS_IDLE_MS).toBeGreaterThanOrEqual(ACTIVITY_INTERVAL_MS * 4);
  });
});

describe("pointerMoved", () => {
  const at = (screenX: number, screenY: number) => ({ screenX, screenY });

  it("初めての位置は動いたと数える", () => {
    expect(pointerMoved(null, at(1, 2))).toBe(true);
  });

  it("画面上の位置が変わったときだけ動いたと数える (スクロールで合成された動きでは出さない)", () => {
    expect(pointerMoved(at(1, 2), at(1, 2))).toBe(false);
    expect(pointerMoved(at(1, 2), at(2, 2))).toBe(true);
    expect(pointerMoved(at(1, 2), at(1, 3))).toBe(true);
  });
});

describe("wakesCards", () => {
  it("文字・矢印・Tab などで出す", () => {
    for (const key of ["a", "ArrowLeft", "Tab", "Enter", " ", "Escape"]) {
      expect(wakesCards(key)).toBe(true);
    }
  });

  it("修飾キーだけの押し下げでは出さない", () => {
    for (const key of ["Meta", "Control", "Alt", "Shift", "CapsLock"]) {
      expect(wakesCards(key)).toBe(false);
    }
  });
});
