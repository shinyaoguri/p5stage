/**
 * 画面をビルドした版と配信中の版の照合 (#843 / #834、ADR 0128)。
 *
 * 見るのは、通知を出すのが「別の版を続けて 2 回見たとき」だけであること、同じ版・確認の
 * 失敗・一時的な応答の揺れ (段階的な配信で古い版と新しい版が交互に返る) で通知を
 * 繰り返さないこと、失敗が続くと間隔が延びて上限で止まること、隠れている間は引かないこと。
 */

import { describe, expect, it } from "vitest";

import {
  CHECK_INTERVAL_MS,
  CONFIRM_DELAY_MS,
  MAX_BACKOFF_MS,
  initialRevisionCheck,
  isCheckDue,
  observeRevision,
  parseServedRevision,
  revisionBody,
  type RevisionCheckState,
  type RevisionObservation,
} from "../src/lib/site/revision-check";

const BUILT = "a".repeat(40);
const NEXT = "b".repeat(40);
const LATER = "c".repeat(40);

/** 観測を順に当て、通知した版の列と最後の状態を返す。 */
function run(
  observations: RevisionObservation[],
  start = 0,
  step = CHECK_INTERVAL_MS
): { notified: string[]; state: RevisionCheckState } {
  let state = initialRevisionCheck(BUILT, start);
  const notified: string[] = [];
  let now = start;
  for (const observation of observations) {
    now += step;
    const result = observeRevision(state, observation, now);
    state = result.state;
    if (result.notify) notified.push(result.notify);
  }
  return { notified, state };
}

const ok = (sha: string): RevisionObservation => ({ ok: true, sha });
const failed: RevisionObservation = { ok: false };

describe("parseServedRevision", () => {
  it("40 桁の小文字の 16 進だけを版として受ける", () => {
    expect(parseServedRevision({ sha: NEXT })).toBe(NEXT);
    expect(parseServedRevision({ sha: NEXT.toUpperCase() })).toBeNull();
    expect(parseServedRevision({ sha: "b".repeat(8) })).toBeNull();
    expect(parseServedRevision({ sha: null })).toBeNull();
    expect(parseServedRevision("b".repeat(40))).toBeNull();
    expect(parseServedRevision(null)).toBeNull();
  });

  it("配信側の応答の形と往復する", () => {
    expect(parseServedRevision(revisionBody(NEXT))).toBe(NEXT);
    expect(parseServedRevision(revisionBody(null))).toBeNull();
  });
});

describe("observeRevision", () => {
  it("同じ版のあいだは通知しない", () => {
    expect(run([ok(BUILT), ok(BUILT), ok(BUILT)]).notified).toEqual([]);
  });

  it("別の版を 1 回見ただけでは通知せず、続けて 2 回見たら 1 度だけ通知する", () => {
    expect(run([ok(NEXT)]).notified).toEqual([]);
    expect(run([ok(NEXT), ok(NEXT)]).notified).toEqual([NEXT]);
    expect(run([ok(NEXT), ok(NEXT), ok(NEXT), ok(NEXT)]).notified).toEqual([
      NEXT,
    ]);
  });

  it("別の版を 1 回見たら、確かめる問い合わせを通常より早く入れる", () => {
    const state = initialRevisionCheck(BUILT, 0);
    const { state: next } = observeRevision(state, ok(NEXT), 1000);
    expect(next.nextAt).toBe(1000 + CONFIRM_DELAY_MS);
    expect(CONFIRM_DELAY_MS).toBeLessThan(CHECK_INTERVAL_MS);
  });

  it("古い版と新しい版が交互に返る揺れでは通知しない", () => {
    expect(
      run([ok(NEXT), ok(BUILT), ok(NEXT), ok(BUILT), ok(NEXT)]).notified
    ).toEqual([]);
  });

  it("確認の失敗をはさんでも、同じ別の版が続けば通知する (失敗は版の観測を消さない)", () => {
    expect(run([ok(NEXT), failed, ok(NEXT)]).notified).toEqual([NEXT]);
  });

  it("失敗だけでは通知しない", () => {
    expect(run([failed, failed, failed, failed]).notified).toEqual([]);
  });

  it("通知した版から戻って再び同じ版になっても、もう一度は通知しない", () => {
    expect(
      run([ok(NEXT), ok(NEXT), ok(BUILT), ok(BUILT), ok(NEXT), ok(NEXT)])
        .notified
    ).toEqual([NEXT]);
  });

  it("通知の後にさらに新しい版が出たら、その版で 1 度だけ通知する", () => {
    expect(
      run([ok(NEXT), ok(NEXT), ok(LATER), ok(LATER), ok(LATER)]).notified
    ).toEqual([NEXT, LATER]);
  });

  it("失敗が続くと間隔が倍々に延び、上限で止まる。成功で元に戻る", () => {
    let state = initialRevisionCheck(BUILT, 0);
    const gaps: number[] = [];
    let now = 0;
    for (let i = 0; i < 8; i++) {
      state = observeRevision(state, failed, now).state;
      gaps.push(state.nextAt - now);
      now = state.nextAt;
    }
    expect(gaps.slice(0, 3)).toEqual([
      CHECK_INTERVAL_MS * 2,
      CHECK_INTERVAL_MS * 4,
      CHECK_INTERVAL_MS * 8,
    ]);
    expect(Math.max(...gaps)).toBe(MAX_BACKOFF_MS);
    state = observeRevision(state, ok(BUILT), now).state;
    expect(state.nextAt - now).toBe(CHECK_INTERVAL_MS);
    expect(state.failures).toBe(0);
  });
});

describe("isCheckDue", () => {
  it("表示中で時刻が来たときだけ引く", () => {
    const state = initialRevisionCheck(BUILT, 0);
    expect(isCheckDue(state, CHECK_INTERVAL_MS - 1, true)).toBe(false);
    expect(isCheckDue(state, CHECK_INTERVAL_MS, true)).toBe(true);
    expect(isCheckDue(state, CHECK_INTERVAL_MS * 10, false)).toBe(false);
  });

  it("ビルドの版が分からない (手元の開発など) ときは引かない", () => {
    const state = initialRevisionCheck(null, 0);
    expect(isCheckDue(state, CHECK_INTERVAL_MS * 10, true)).toBe(false);
  });
});
