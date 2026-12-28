/**
 * `PreviewHost` が、作品が止まらなくなったことをいつ見張るか (#586)。判断そのものは
 * `stall-watch.test.ts`。ここでは、尋ねてよい相手にだけ尋ねることと、ランナーの返事を見張りへ
 * 渡すことを見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROTOCOL_VERSION, envelope } from "@p5stage/shared";

import { PreviewHost } from "../src/scripts/preview-host";

const ORIGIN = "https://preview.example";
const FILES = { "index.html": "<html></html>" };

let receive: ((event: unknown) => void) | null = null;
let sent: string[] = [];
let targets: string[] = [];
const contentWindow = {
  postMessage: (data: { message: { type: string } }, target: string) => {
    sent.push(data.message.type);
    targets.push(target);
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  receive = null;
  sent = [];
  targets = [];
  vi.stubGlobal("document", {
    documentElement: { lang: "ja" },
    visibilityState: "visible",
    createElement: () => {
      const attributes = new Map<string, string>();
      return {
        contentWindow,
        setAttribute: (name: string, value: string) =>
          attributes.set(name, value),
        getAttribute: (name: string) => attributes.get(name) ?? null,
        remove: () => undefined,
        replaceWith: () => undefined,
      };
    },
  });
  vi.stubGlobal("window", {
    addEventListener: (_type: string, listener: (event: unknown) => void) => {
      receive = listener;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const fromRunner = (message: object) =>
  receive?.({ origin: ORIGIN, source: contentWindow, data: envelope(message) });

function createHost(onStalled?: (stalled: boolean) => void): PreviewHost {
  const container = { appendChild: () => undefined } as unknown as HTMLElement;
  return new PreviewHost(container, { previewOrigin: ORIGIN, onStalled });
}

describe("PreviewHost の見張り (#586)", () => {
  it("返事が無ければ知らせ、返事が届けば取り下げる", () => {
    const onStalled = vi.fn();
    const host = createHost(onStalled);
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    expect(sent).toEqual(["run", "ping"]);

    vi.advanceTimersByTime(20_000);
    expect(onStalled.mock.calls).toEqual([[true]]);
    fromRunner({ type: "pong" });
    expect(onStalled.mock.calls).toEqual([[true], [false]]);
  });

  it("つながる前に頼んだ実行は、送ってから見張る", () => {
    const onStalled = vi.fn();
    const host = createHost(onStalled);
    host.run(FILES);
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([]);
    expect(onStalled).not.toHaveBeenCalled();

    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    expect(sent).toEqual(["run", "ping"]);
  });

  it("ping を知らない古いランナーには尋ねず、知らせもしない", () => {
    const onStalled = vi.fn();
    const host = createHost(onStalled);
    fromRunner({ type: "ready", protocolVersion: 10 });
    host.run(FILES);
    fromRunner({ type: "rendered", gen: 1 });
    host.stop();
    vi.advanceTimersByTime(120_000);
    expect(sent).toEqual(["run", "stop"]);
    expect(onStalled).not.toHaveBeenCalled();
  });

  it("知らせる先を渡さない画面 (作品ページ・カード) では尋ねない", () => {
    const host = createHost();
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    vi.advanceTimersByTime(120_000);
    expect(sent).toEqual(["run"]);
  });

  it("前の実行が遅れて画面に出ても、最後の実行を待つのはやめない", () => {
    const onStalled = vi.fn();
    const host = createHost(onStalled);
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    fromRunner({ type: "pong" });
    host.run(FILES);
    fromRunner({ type: "pong" });
    fromRunner({ type: "rendered", gen: 1 });
    // 2 つ目の実行はまだ画面に出ていないので、返事がある限り何度でも尋ねる。
    sent = [];
    for (let i = 0; i < 3; i += 1) {
      vi.advanceTimersByTime(2_000);
      fromRunner({ type: "pong" });
    }
    expect(sent).toEqual(["ping", "ping", "ping"]);
  });

  it("ランナーを読み込み直したら、前の知らせを取り下げる", () => {
    const onStalled = vi.fn();
    const host = createHost(onStalled);
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    vi.advanceTimersByTime(20_000);
    host.reload("autoplay");
    vi.advanceTimersByTime(60_000);
    expect(onStalled.mock.calls).toEqual([[true], [false]]);
  });
});

describe("止まらなくなった作品の動かし直し (#681)", () => {
  const FRESH = "https://fresh.example";
  const ready = { type: "ready", protocolVersion: PROTOCOL_VERSION };
  /** 動かし直した先のランナーから届いた知らせ。 */
  const fromFresh = (message: object) =>
    receive?.({
      origin: FRESH,
      source: contentWindow,
      data: envelope(message),
    });

  function stalledHost(nextOrigin?: () => string) {
    const onStalled = vi.fn();
    const container = {
      appendChild: () => undefined,
    } as unknown as HTMLElement;
    const host = new PreviewHost(container, {
      previewOrigin: ORIGIN,
      onStalled,
      ...(nextOrigin && { nextOrigin }),
    });
    fromRunner(ready);
    host.run(FILES);
    vi.advanceTimersByTime(20_000);
    expect(onStalled.mock.calls).toEqual([[true]]);
    sent = [];
    targets = [];
    return { host, onStalled };
  }

  it("次の実行は、新しいオリジンのランナーがつながってから送る", () => {
    const { host, onStalled } = stalledHost(() => FRESH);
    host.run(FILES);
    expect(onStalled.mock.calls).toEqual([[true], [false]]);
    expect(sent).toEqual([]);

    // 固まっていた前のランナーが今になって応えても、相手にしない。
    fromRunner(ready);
    expect(sent).toEqual([]);

    fromFresh(ready);
    expect(sent).toEqual(["run", "ping"]);
    expect(new Set(targets)).toEqual(new Set([FRESH]));
  });

  it("停止でも、固まったランナーを捨てる", () => {
    const { host } = stalledHost(() => FRESH);
    host.stop();
    fromFresh(ready);
    expect(sent).toEqual(["stop", "ping"]);
  });

  it("止まっていない間は、同じランナーで実行し直す", () => {
    const nextOrigin = vi.fn(() => FRESH);
    const { host } = stalledHost(nextOrigin);
    fromRunner({ type: "pong" });
    host.run(FILES);
    expect(nextOrigin).not.toHaveBeenCalled();
    expect(new Set(targets)).toEqual(new Set([ORIGIN]));
  });

  it("動かし直す先を渡さなければ、同じランナーに送り続ける", () => {
    const { host } = stalledHost();
    host.run(FILES);
    expect(sent).toEqual(["run"]);
    expect(targets).toEqual([ORIGIN]);
  });

  it("ランナーがつながらないことも知らせる", () => {
    const onStalled = vi.fn();
    const container = {
      appendChild: () => undefined,
    } as unknown as HTMLElement;
    const host = new PreviewHost(container, {
      previewOrigin: ORIGIN,
      onStalled,
      nextOrigin: () => FRESH,
    });
    host.run(FILES);
    vi.advanceTimersByTime(20_000);
    expect(onStalled.mock.calls).toEqual([[true]]);
    host.run(FILES);
    fromFresh(ready);
    expect(sent).toEqual(["run", "ping"]);
  });
});

describe("PreviewHost の撮影の答えの使った入力 (#1042)", () => {
  const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

  it.each([
    ["カメラを使った", ["camera"], ["camera"]],
    ["何も使っていない", [], []],
    ["載せない版 11 までのランナー", undefined, null],
  ])("%s答えを、撮れた画像と一緒に渡す", async (_label, media, expected) => {
    const host = createHost();
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    fromRunner({ type: "rendered", gen: 1 });
    const captured = host.capture(FILES);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["run", "capture"]);

    fromRunner({
      type: "thumbnail",
      gen: 1,
      image,
      reason: null,
      ...(media === undefined ? {} : { media }),
    });
    const result = await captured;
    expect(result?.image).toBe(image);
    expect(result?.media).toEqual(expected);
  });
});

describe("PreviewHost の録画の答えの使った入力 (#1047)", () => {
  const video = new Blob([new Uint8Array([1, 2, 3])], { type: "video/webm" });

  it.each([
    ["カメラを使った", ["camera"], ["camera"]],
    ["何も使っていない", [], []],
    ["載せない版 12 までのランナー", undefined, null],
  ])("%s答えを、撮れた動画と一緒に渡す", async (_label, media, expected) => {
    const host = createHost();
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    fromRunner({ type: "rendered", gen: 1 });
    const recorded = host.record(FILES);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["run", "record"]);

    fromRunner({
      type: "motion",
      gen: 1,
      video,
      reason: null,
      ...(media === undefined ? {} : { media }),
    });
    const result = await recorded;
    expect(result?.video).toBe(video);
    expect(result?.media).toEqual(expected);
  });

  it("撮れなかった答えは null", async () => {
    const host = createHost();
    fromRunner({ type: "ready", protocolVersion: PROTOCOL_VERSION });
    host.run(FILES);
    fromRunner({ type: "rendered", gen: 1 });
    const recorded = host.record(FILES);
    await vi.advanceTimersByTimeAsync(0);
    fromRunner({ type: "motion", gen: 1, video: null, reason: "再実行" });
    await expect(recorded).resolves.toBeNull();
  });
});

it("同じ作品の別環境から ready が届いてもコードを送らない", () => {
  const container = { appendChild: () => undefined } as unknown as HTMLElement;
  const label = "https://s-xj4bnp4pahh6uqkbidpf3lrcem";
  const origin = label + "-beta.p5stage.org";
  const host = new PreviewHost(container, { previewOrigin: origin });
  const ready = (sender: string) =>
    receive?.({
      origin: sender,
      source: contentWindow,
      data: envelope({ type: "ready", protocolVersion: PROTOCOL_VERSION }),
    });
  host.run(FILES);
  ready(label + ".p5stage.org");
  ready(label + "-dev.p5stage.org");
  expect(sent).toEqual([]);
  ready(origin);
  expect(sent).toContain("run");
  // 宛先も名指しする。差し替わった別オリジンの文書へコードを渡さない。
  expect(new Set(targets)).toEqual(new Set([origin]));
});
