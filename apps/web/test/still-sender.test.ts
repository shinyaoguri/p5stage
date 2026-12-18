/**
 * 編集の回ごとの静止画を撮って送る役 (#447 の段 2 / #1042 / ADR 0156 決定 5・6)。撮り方
 * (待ち・間隔・最後は撮る・止めたら送らない・送り直し) は作業中だけの画像と共通で、
 * `live-frame-sender.test.ts` が見ている。ここでは静止画で違うところを見る。
 *
 * - スタジオに見せているかに依らず、受け口 (`/stills`) へ JPEG で送る
 * - カメラかマイクを使った実行の分と、使ったか分からない (古いランナーの) 分は送らない
 * - 間隔は 30 秒で、保存が続いても最後の 1 つを撮る
 * - 同じ版はこのタブで二度送らない
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MAX_STILL_BYTES,
  STILL_CAPTURE_INTERVAL_MS,
} from "../src/lib/sketches/stills";
import { FRAME_SETTLE_MS } from "../src/scripts/sketch/frame-sender";
import { StillSender, stillAllowed } from "../src/scripts/sketch/still-sender";

const offer = (revision: string) => ({
  sketchId: "sketch",
  revision,
  files: { "sketch.js": revision },
});

function setup(
  options: {
    media?: () => readonly ("camera" | "microphone")[] | null | undefined;
    size?: number;
    status?: () => number;
  } = {}
) {
  const sent: string[] = [];
  const capture = vi.fn(() =>
    Promise.resolve({
      image: new Blob(["png"]),
      media: options.media === undefined ? [] : options.media(),
    })
  );
  const send = vi.fn((input: string) => {
    sent.push(new URL(input, "https://p5stage.test").searchParams.get("rev")!);
    return Promise.resolve(
      new Response(null, { status: options.status?.() ?? 204 })
    );
  });
  const sender = new StillSender({
    capture,
    encode: () => Promise.resolve(new Blob(["x".repeat(options.size ?? 10)])),
    send: send as unknown as typeof fetch,
  });
  sender.setActive(true);
  return { sender, sent, capture, send };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("StillSender", () => {
  it("少し待ってから撮り、静止画の受け口へ版と一緒に JPEG で送る", async () => {
    const { sender, sent, send } = setup();
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(FRAME_SETTLE_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["r1"]);
    expect(send).toHaveBeenCalledWith(
      "/api/sketches/sketch/stills?rev=r1",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
      })
    );
  });

  it.each([
    ["カメラを使った", ["camera"] as const],
    ["マイクを使った", ["microphone"] as const],
    ["使ったか分からない (載せない古いランナー)", null],
    ["答えに無い", undefined],
  ])("%s実行の分は送らない", async (_label, media) => {
    const { sender, send, capture } = setup({ media: () => media });
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("保存が続いても 30 秒より細かく撮らず、最後の保存は撮る", async () => {
    const { sender, sent } = setup();
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(FRAME_SETTLE_MS);
    sender.offer(offer("r2"));
    await vi.advanceTimersByTimeAsync(3_000);
    sender.offer(offer("r3"));
    await vi.advanceTimersByTimeAsync(STILL_CAPTURE_INTERVAL_MS - 3_001);
    expect(sent).toEqual(["r1"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(["r1", "r3"]);
  });

  it("送れた版は二度送らない。断られた版は、また渡されたら撮り直す", async () => {
    const { sender, sent, capture } = setup();
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(FRAME_SETTLE_MS);
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(STILL_CAPTURE_INTERVAL_MS * 2);
    expect(sent).toEqual(["r1"]);
    expect(capture).toHaveBeenCalledTimes(1);

    const refused = setup({ status: () => 409 });
    refused.sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(FRAME_SETTLE_MS);
    refused.sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(STILL_CAPTURE_INTERVAL_MS);
    expect(refused.sent).toEqual(["r1", "r1"]);
  });

  it("上限を超える画像は送らない", async () => {
    const { sender, send } = setup({ size: MAX_STILL_BYTES + 1 });
    sender.offer(offer("r1"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("stillAllowed", () => {
  it.each([
    [[], true],
    [["camera"], false],
    [["microphone"], false],
    [["camera", "microphone"], false],
    [null, false],
    [undefined, false],
  ] as const)("%j なら %s", (media, expected) => {
    expect(stillAllowed(media)).toBe(expected);
  });
});
