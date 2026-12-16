/**
 * 作業中だけの画像を撮って送る役 (#919 / ADR 0144)。いつ撮るか・いつ送らないかを、偽の撮影と
 * 送信で確かめる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LIVE_FRAME_CAPTURE_INTERVAL_MS,
  LIVE_FRAME_REFRESH_MS,
  MAX_LIVE_FRAME_BYTES,
} from "../src/lib/live/live-frame";
import { canShareLiveFrame } from "../src/scripts/sketch/live-frame-control";
import {
  LIVE_FRAME_RETRY_LIMIT,
  LIVE_FRAME_SETTLE_MS,
  LiveFrameSender,
} from "../src/scripts/sketch/live-frame-sender";
import { refreshDelay } from "../src/scripts/studios/working-refresh";

const offer = (revision: string) => ({
  sketchId: "sketch",
  revision,
  files: { "sketch.js": revision },
});

function setup(
  options: {
    capture?: () => Promise<{ image: Blob } | null>;
    size?: number;
    status?: () => number;
  } = {}
) {
  const sent: string[] = [];
  const capture = vi.fn(
    options.capture ?? (() => Promise.resolve({ image: new Blob(["png"]) }))
  );
  const send = vi.fn((input: string) => {
    sent.push(new URL(input, "https://p5stage.test").searchParams.get("rev")!);
    return Promise.resolve(
      new Response(null, { status: options.status?.() ?? 204 })
    );
  });
  const sender = new LiveFrameSender({
    capture,
    encode: () => Promise.resolve(new Blob(["x".repeat(options.size ?? 10)])),
    send: send as unknown as typeof fetch,
  });
  return { sender, sent, capture, send };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("LiveFrameSender", () => {
  it("見せている間だけ、少し待ってから撮って版と一緒に送る", async () => {
    const { sender, sent, send } = setup();
    sender.offer(offer("before"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_SETTLE_MS);
    expect(sent).toEqual([]);

    sender.setActive(true);
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_SETTLE_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["r1"]);
    expect(send).toHaveBeenCalledWith(
      "/api/sketches/sketch/live-frame?rev=r1",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("保存が続いても間隔より細かく撮らず、最後の保存は必ず撮る", async () => {
    const { sender, sent } = setup();
    sender.setActive(true);
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_SETTLE_MS);
    sender.offer(offer("r2"));
    await vi.advanceTimersByTimeAsync(3_000);
    sender.offer(offer("r3"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_CAPTURE_INTERVAL_MS - 3_001);
    expect(sent).toEqual(["r1"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["r1", "r3"]);
  });

  it("撮れなければ (動いている中身が違うなど) 送らない", async () => {
    const { sender, send } = setup({ capture: () => Promise.resolve(null) });
    sender.setActive(true);
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("撮っている最中に止めたら送らず、待っている分も捨てる", async () => {
    let finish: (value: { image: Blob }) => void = () => {};
    const { sender, send } = setup({
      capture: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    sender.setActive(true);
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_SETTLE_MS);
    sender.offer(offer("r2"));
    sender.setActive(false);
    finish({ image: new Blob(["png"]) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
  });

  it("回線・混雑の失敗は上限まで送り直し、断られたら送り直さない", async () => {
    const busy = setup({ status: () => 503 });
    busy.sender.setActive(true);
    busy.sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_CAPTURE_INTERVAL_MS * 10);
    expect(busy.sent).toHaveLength(1 + LIVE_FRAME_RETRY_LIMIT);

    const refused = setup({ status: () => 409 });
    refused.sender.setActive(true);
    refused.sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_CAPTURE_INTERVAL_MS * 10);
    expect(refused.sent).toHaveLength(1);
  });

  it("大きすぎる画像は送らない", async () => {
    const { sender, send } = setup({ size: MAX_LIVE_FRAME_BYTES + 1 });
    sender.setActive(true);
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(LIVE_FRAME_SETTLE_MS);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("切り替えを出すか", () => {
  const none = {
    onAir: false,
    onAirStudio: false,
    onAirAuto: false,
    studioTied: true,
    studioShareOff: false,
  };
  it.each([
    ["見せていない", none, false],
    ["自動の回", { ...none, onAirStudio: true, onAirAuto: true }, true],
    ["選んだスタジオのライブ", { ...none, onAirStudio: true }, true],
    ["スタジオに出した公開のライブ", { ...none, onAir: true }, true],
    [
      "どのスタジオにも出していない公開のライブ",
      { ...none, onAir: true, studioTied: false },
      false,
    ],
    [
      "「この回はスタジオに見せない」を選んだ公開のライブ",
      { ...none, onAir: true, studioShareOff: true },
      false,
    ],
    [
      "「この回は見せない」の後に自分で選んだスタジオのライブ",
      { ...none, onAirStudio: true, studioShareOff: true },
      true,
    ],
  ])("%s", (_label, sharing, expected) => {
    expect(canShareLiveFrame(sharing)).toBe(expected);
  });
});

describe("コレクションのページの引き直し", () => {
  it("前後 1 割ずらし、教室で開いたページの要求を揃えない", () => {
    expect(refreshDelay(0)).toBe(LIVE_FRAME_REFRESH_MS * 0.9);
    expect(refreshDelay(0.5)).toBe(LIVE_FRAME_REFRESH_MS);
    expect(refreshDelay(0.999)).toBeLessThan(LIVE_FRAME_REFRESH_MS * 1.1);
  });
});
