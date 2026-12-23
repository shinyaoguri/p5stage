import { describe, expect, it } from "vitest";

import { RECEIVER_STATES, envelope, parseReceiverMessage } from "../src";

describe("受け側からの知らせ", () => {
  it.each(RECEIVER_STATES)("%s を読む", (state) => {
    const message = { type: "receiver-state", state } as const;
    expect(parseReceiverMessage(envelope(message))).toEqual(message);
  });

  it("封筒の無いもの・知らない種類・知らない状態は捨てる", () => {
    for (const value of [
      null,
      "receiver-state",
      { type: "receiver-state", state: "showing" },
      envelope({ type: "ready", state: "showing" }),
      envelope({ type: "receiver-state", state: "ended" }),
      envelope({ type: "receiver-state" }),
    ]) {
      expect(parseReceiverMessage(value)).toBeNull();
    }
  });
});
