import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHANNEL, PROTOCOL_VERSION, envelope } from "@p5stage/shared";

const WEB_ORIGIN = "https://web.example";

/**
 * ランナーの入口は読み込むと動き出すので、触る分だけの文書を先に置いてから読み込む。
 * 返すのは、ランナーが本体へ送ったものと、ランナーへメッセージを届ける関数。
 */
async function startRunner() {
  const sent: { message: unknown; target: string }[] = [];
  const listeners: ((event: unknown) => void)[] = [];
  const parent = {
    postMessage: (data: { channel: string; message: unknown }, to: string) => {
      expect(data.channel).toBe(CHANNEL);
      sent.push({ message: data.message, target: to });
    },
  };
  const frame = () => ({
    style: {},
    setAttribute: () => undefined,
    addEventListener: () => undefined,
  });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    body: { appendChild: () => undefined },
    createElement: frame,
    querySelector: () => ({ content: WEB_ORIGIN }),
  });
  vi.stubGlobal("window", {
    parent,
    location: { origin: "https://preview.example" },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "message") listeners.push(listener);
    },
  });
  vi.resetModules();
  await import("../../client/src/runner-main");
  const deliver = (event: {
    data: unknown;
    origin?: string;
    source?: unknown;
  }) => {
    for (const listener of listeners) {
      listener({ origin: WEB_ORIGIN, source: parent, ...event });
    }
  };
  return { sent, deliver };
}

beforeEach(() => {
  // Service Worker の無い環境として blob の配り方に倒れる。その断りは要らない。
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ランナーの生存確認 (#586)", () => {
  it("ping に、本体だけへ pong を返す", async () => {
    const { sent, deliver } = await startRunner();
    expect(sent).toEqual([
      {
        message: { type: "ready", protocolVersion: PROTOCOL_VERSION },
        target: WEB_ORIGIN,
      },
    ]);
    deliver({ data: envelope({ type: "ping" }) });
    expect(sent.slice(1)).toEqual([
      { message: { type: "pong" }, target: WEB_ORIGIN },
    ]);
  });

  it("本体以外からの ping には答えない", async () => {
    const { sent, deliver } = await startRunner();
    const ping = envelope({ type: "ping" });
    deliver({ data: ping, origin: "https://elsewhere.example" });
    deliver({ data: ping, source: {} });
    expect(sent).toHaveLength(1);
  });
});
