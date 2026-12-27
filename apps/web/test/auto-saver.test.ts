/** 自動保存の順番と、失敗の後の動き (#1463 / ADR 1461)。 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AutoSaver,
  IDLE_MS,
  RETRY_MS,
  SLOW_MS,
  type SaveState,
} from "../src/scripts/autosave/auto-saver";
import {
  saveRequest,
  type SaveFailure,
  type SaveResult,
} from "../src/scripts/autosave/save-request";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 1 つの欄を持つ編集画面。返事は `replies` から順に、`hold` なら手で返す。 */
function editor(options: { hold?: boolean } = {}) {
  let value = "a";
  let saved = "a";
  const sent: string[] = [];
  const states: SaveState[] = [];
  const replies: SaveResult[] = [];
  const held: ((result: SaveResult) => void)[] = [];
  const saver = new AutoSaver({
    onState: (state) => states.push(state),
    collect: () => {
      const now = value;
      if (now === saved) return { kind: "clean" };
      if (now === "") return { kind: "invalid" };
      return {
        kind: "ready",
        send: () => {
          sent.push(now);
          if (options.hold) return new Promise((resolve) => held.push(resolve));
          return Promise.resolve(replies.shift() ?? { ok: true });
        },
        settled: () => {
          saved = now;
        },
      };
    },
  });
  return {
    saver,
    sent,
    states,
    fail: (failure: SaveFailure) => replies.push({ ok: false, failure }),
    reply: async (result: SaveResult) => {
      held.shift()?.(result);
      await vi.advanceTimersByTimeAsync(0);
    },
    type: (next: string, idle?: number) => {
      value = next;
      saver.touch(idle);
    },
    choose: async (next: string) => {
      value = next;
      saver.commit();
      await vi.advanceTimersByTimeAsync(0);
    },
    statuses: () => states.map(({ status }) => status),
  };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("AutoSaver", () => {
  it("手が止まってから、最後の値を 1 回だけ送る", async () => {
    const e = editor();
    e.type("ab");
    await wait(IDLE_MS - 1);
    e.type("abc");
    await wait(IDLE_MS - 1);
    expect(e.sent).toEqual([]);
    await wait(1);
    expect(e.sent).toEqual(["abc"]);
    expect(e.statuses()).toEqual(["dirty", "dirty", "saving", "saved"]);
  });

  it("一区切りついた変更は待たずに送る", async () => {
    const e = editor();
    await e.choose("b");
    expect(e.sent).toEqual(["b"]);
    expect(e.saver.state).toEqual({ status: "saved", at: 1_000_000 });
  });

  it("送る前に元へ戻したら、送らずに保存済みへ戻る", async () => {
    const e = editor();
    e.type("ab");
    e.type("a");
    await wait(IDLE_MS);
    expect(e.sent).toEqual([]);
    expect(e.saver.state).toEqual({ status: "saved", at: null });
  });

  it("送っている間の変更は、返事の後に最新の値で送る", async () => {
    const e = editor({ hold: true });
    await e.choose("b");
    e.type("bc");
    e.type("bcd");
    await wait(IDLE_MS * 2);
    expect(e.sent).toEqual(["b"]);
    await e.reply({ ok: true });
    expect(e.saver.state.status).toBe("dirty");
    await wait(IDLE_MS);
    expect(e.sent).toEqual(["b", "bcd"]);
    await e.reply({ ok: true });
    expect(e.saver.state.status).toBe("saved");
  });

  it("返事が遅いと、時間がかかっていると知らせる", async () => {
    const e = editor({ hold: true });
    await e.choose("b");
    await wait(SLOW_MS);
    expect(e.saver.state).toEqual({ status: "saving", slow: true });
    await e.reply({ ok: true });
    expect(e.saver.state.status).toBe("saved");
  });

  it("受け取れない値は送らず、直したら送る", async () => {
    const e = editor();
    await e.choose("");
    expect(e.saver.state).toEqual({ status: "dirty", invalid: true });
    expect(e.saver.leave()).toBe(true);
    e.type("b");
    await wait(IDLE_MS);
    expect(e.sent).toEqual(["b"]);
  });

  it("つながらない間は理由を出したまま、間を空けて送り直す", async () => {
    const e = editor();
    e.fail({ kind: "offline" });
    e.fail({ kind: "offline" });
    await e.choose("b");
    await wait(RETRY_MS[0]);
    expect(e.sent).toHaveLength(2);
    await wait(RETRY_MS[1] - 1);
    expect(e.sent).toHaveLength(2);
    await wait(1);
    expect(e.sent).toHaveLength(3);
    expect(e.statuses()).toEqual(["saving", "failed", "failed", "saved"]);
  });

  it("つながったら、間隔を待たずに送る", async () => {
    const e = editor();
    e.fail({ kind: "offline" });
    await e.choose("b");
    e.saver.wake();
    await wait(0);
    expect(e.saver.state.status).toBe("saved");
    // 予約していた送り直しは残らない。
    await wait(RETRY_MS[0]);
    expect(e.sent).toHaveLength(2);
  });

  it("上限の間は何を変えても送らず、明けたら最新の値で送る", async () => {
    const e = editor();
    e.fail({ kind: "limited", until: 1_000_000 + 5_000 });
    await e.choose("b");
    e.type("bc");
    e.saver.wake();
    await e.choose("bcd");
    await wait(4_999);
    expect(e.sent).toEqual(["b"]);
    await wait(1);
    expect(e.sent).toEqual(["b", "bcd"]);
  });

  it("ログインが切れたら自分では送り直さず、戻ってきたら送る", async () => {
    const e = editor();
    e.fail({ kind: "loggedOut" });
    await e.choose("b");
    await wait(10 * 60_000);
    expect(e.sent).toHaveLength(1);
    e.saver.wake();
    await wait(0);
    expect(e.saver.state.status).toBe("saved");
  });

  it("断られたら自分では送り直さず、直したら送る", async () => {
    const e = editor();
    e.fail({ kind: "rejected", message: "長すぎます", final: true });
    await e.choose("b");
    e.saver.wake();
    await wait(10 * 60_000);
    expect(e.sent).toHaveLength(1);
    e.type("c");
    // 直すまでの間も、断られた理由は消えない。
    expect(e.saver.state.status).toBe("failed");
    await wait(IDLE_MS);
    expect(e.sent).toEqual(["b", "c"]);
  });

  it("失敗の間は、送り直しても「保存中」へ替えず、押しかけたボタンを消さない", async () => {
    const e = editor();
    e.fail({ kind: "rejected", message: "変更されました", final: false });
    await e.choose("b");
    e.fail({ kind: "rejected", message: "変更されました", final: false });
    await e.choose("c");
    expect(e.sent).toEqual(["b", "c"]);
    expect(e.statuses()).toEqual(["saving", "failed", "failed"]);
  });

  it("離れるとき、まだ送っていない変更を送る。残るものが無ければ引き止めない", async () => {
    const e = editor();
    expect(e.saver.leave()).toBe(false);
    e.type("b");
    expect(e.saver.leave()).toBe(false);
    expect(e.sent).toEqual(["b"]);
  });

  it("保存できていなければ、離れる前に引き止める", async () => {
    const e = editor();
    e.fail({ kind: "offline" });
    await e.choose("b");
    expect(e.saver.leave()).toBe(true);
  });
});

describe("AutoSaver の区切り", () => {
  it("flush は、返事を待つ間の変更まで送り切る", async () => {
    const e = editor({ hold: true });
    await e.choose("b");
    e.type("c");
    const done = vi.fn();
    void e.saver.flush().then(done);
    await e.reply({ ok: true });
    expect(e.sent).toEqual(["b", "c"]);
    expect(done).not.toHaveBeenCalled();
    await e.reply({ ok: true });
    expect(done).toHaveBeenCalled();
    expect(e.saver.state.status).toBe("saved");
  });

  it("対象が替わったら、前の返事も残りの予約も引き継がない", async () => {
    const e = editor({ hold: true });
    await e.choose("b");
    e.saver.reset();
    await e.reply({ ok: false, failure: { kind: "server" } });
    await wait(SLOW_MS + RETRY_MS[0]);
    expect(e.sent).toEqual(["b"]);
    expect(e.saver.state).toEqual({ status: "saved", at: null });
  });

  it("送っている間にもう一度区切っても、保存した時刻を失わない", async () => {
    const { saver, sent, choose, reply } = editor({ hold: true });
    await choose("b");
    saver.commit();
    const flushed = saver.flush();
    await reply({ ok: true });
    await flushed;
    expect(sent).toEqual(["b"]);
    expect(saver.state).toEqual({ status: "saved", at: 1_000_000 });
  });

  it("止めたら、残りを捨てて何も送らない (捨てて閉じた後に画面が隠れても)", async () => {
    const { saver, sent, type } = editor();
    type("b");
    saver.stop();
    expect(saver.state.status).toBe("saved");
    expect(saver.leave()).toBe(false);
    saver.commit();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([]);
  });

  it("待つ長さは欄ごとに変えられる", async () => {
    const e = editor();
    e.type("b", 5_000);
    await wait(4_999);
    expect(e.sent).toEqual([]);
    await wait(1);
    expect(e.sent).toEqual(["b"]);
  });
});

describe("saveRequest", () => {
  const respond = (status: number, body: unknown = {}, headers = {}) =>
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(JSON.stringify(body), { status, headers }))
    );
  const failure = async () => {
    const result = await saveRequest("/api/x", "PATCH", {});
    return result.ok ? null : result.failure;
  };

  it("理由を、次にすることで見分ける", async () => {
    respond(200);
    expect(await failure()).toBeNull();
    respond(401);
    expect(await failure()).toEqual({ kind: "loggedOut" });
    respond(503);
    expect(await failure()).toEqual({ kind: "server" });
    respond(429, {}, { "Retry-After": "30" });
    expect(await failure()).toEqual({ kind: "limited", until: 1_030_000 });
    respond(400, { error: "invalid_input", message: "長すぎます" });
    expect(await failure()).toEqual({
      kind: "rejected",
      code: "invalid_input",
      message: "長すぎます",
      final: true,
    });
    respond(404, { error: "not_found", message: "見つかりません" });
    expect(await failure()).toMatchObject({ kind: "rejected", final: false });
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    expect(await failure()).toEqual({ kind: "offline" });
  });
});
