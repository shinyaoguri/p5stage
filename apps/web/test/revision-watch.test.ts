/**
 * 版の照合を回す部分 (#843 / ADR 0128)。時刻・表示状態・問い合わせを偽物に差し替え、
 * 隠れている間は引かないこと、表示に戻ると時刻が過ぎていれば引くこと、確かめた新しい版で
 * 1 度だけ知らせること、失敗で知らせないことを見る。
 */

import { describe, expect, it } from "vitest";

import {
  CHECK_INTERVAL_MS,
  CONFIRM_DELAY_MS,
} from "../src/lib/site/revision-check";
import {
  watchRevision,
  type RevisionWatchDeps,
} from "../src/scripts/ui/revision-watch";

const BUILT = "a".repeat(40);
const NEXT = "b".repeat(40);

/** 問い合わせ (fetch → json → then) の完了を待つ。 */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness(serve: () => Response | Promise<Response> | Error) {
  let now = 0;
  let visible = true;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextId = 1;
  const wakes: (() => void)[] = [];
  const requests: string[] = [];
  const deps: RevisionWatchDeps = {
    fetch: async (url) => {
      requests.push(url);
      const result = serve();
      if (result instanceof Error) throw result;
      return result;
    },
    now: () => now,
    visible: () => visible,
    onWake: (wake) => wakes.push(wake),
    setTimeout: (run, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id) => timers.delete(id as number),
  };
  /** 時刻を進め、期限の来たタイマーを順に走らせる (問い合わせの完了も待つ)。 */
  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].run();
      await settle();
    }
    now = end;
  }
  async function wake() {
    for (const w of wakes) w();
    await settle();
  }
  return {
    deps,
    requests,
    advance,
    wake,
    hide: () => (visible = false),
    show: () => (visible = true),
  };
}

const served = (sha: string | null) => () => Response.json({ sha });

describe("watchRevision", () => {
  it("ビルドの版が無ければ何も引かない", async () => {
    const h = harness(served(NEXT));
    watchRevision(null, () => {}, { deps: h.deps });
    await h.advance(CHECK_INTERVAL_MS * 10);
    expect(h.requests).toEqual([]);
  });

  it("新しい版を確かめたら 1 度だけ知らせる", async () => {
    const h = harness(served(NEXT));
    const updates: string[] = [];
    watchRevision(BUILT, (sha) => updates.push(sha), { deps: h.deps });
    await h.advance(CHECK_INTERVAL_MS);
    expect(h.requests).toHaveLength(1);
    expect(updates).toEqual([]);
    await h.advance(CONFIRM_DELAY_MS);
    expect(updates).toEqual([NEXT]);
    await h.advance(CHECK_INTERVAL_MS * 5);
    expect(updates).toEqual([NEXT]);
  });

  it("隠れている間は引かず、表示に戻ったら時刻が過ぎていれば引く", async () => {
    const h = harness(served(BUILT));
    watchRevision(BUILT, () => {}, { deps: h.deps });
    h.hide();
    await h.advance(CHECK_INTERVAL_MS * 3);
    expect(h.requests).toEqual([]);
    h.show();
    await h.wake();
    expect(h.requests).toHaveLength(1);
    // 直後のフォーカスでは時刻が来ていないので引かない。
    await h.wake();
    expect(h.requests).toHaveLength(1);
  });

  it("次の時刻は問い合わせを始めた時刻から数え、応答を待つ間に時刻が進んでもずれない", async () => {
    // 応答が届く前に時刻が確かめの間隔を越えて進んでも (#868 の E2E で時計を早送りしたとき)、
    // 確かめの問い合わせは応答が届いた時点で引く。届いた時刻から数え直すと、さらに 2 分待つ。
    let answer: (response: Response) => void = () => {};
    const h = harness(() => new Promise((resolve) => (answer = resolve)));
    const updates: string[] = [];
    watchRevision(BUILT, (sha) => updates.push(sha), { deps: h.deps });
    await h.advance(CHECK_INTERVAL_MS);
    expect(h.requests).toHaveLength(1);
    await h.advance(CONFIRM_DELAY_MS);
    answer(Response.json({ sha: NEXT }));
    await settle();
    await h.advance(0);
    expect(h.requests).toHaveLength(2);
    answer(Response.json({ sha: NEXT }));
    await settle();
    expect(updates).toEqual([NEXT]);
  });

  it("問い合わせの失敗・壊れた応答では知らせない", async () => {
    let i = 0;
    const h = harness(() =>
      i++ % 2 ? new Error("offline") : new Response("<html>", { status: 503 })
    );
    const updates: string[] = [];
    watchRevision(BUILT, (sha) => updates.push(sha), { deps: h.deps });
    await h.advance(CHECK_INTERVAL_MS * 40);
    expect(h.requests.length).toBeGreaterThan(1);
    expect(updates).toEqual([]);
  });
});
