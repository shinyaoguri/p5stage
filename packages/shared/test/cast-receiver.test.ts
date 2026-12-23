import { describe, expect, it } from "vitest";

import {
  RECEIVER_STATES,
  defaultCastOutput,
  envelope,
  parseLayoutMessage,
  parseReceiverMessage,
  readReceiverPlace,
  receiverUrl,
} from "../src";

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

describe("受け側への並び", () => {
  const canvas = { width: 1920, height: 1080 };
  const layout = {
    canvas,
    fit: "contain",
    output: defaultCastOutput(canvas, canvas),
  } as const;

  it("封筒に入った正しい並びだけを読む", () => {
    expect(parseLayoutMessage(envelope({ type: "layout", layout }))).toEqual(
      layout
    );
    for (const value of [
      null,
      { type: "layout", layout },
      envelope({ type: "run", layout }),
      envelope({ type: "layout" }),
      envelope({ type: "layout", layout: { ...layout, fit: "zoom" } }),
    ]) {
      expect(parseLayoutMessage(value)).toBeNull();
    }
  });

  it("置かれた所を URL で伝える。印の無い URL は前の版の操作画面", () => {
    const url = new URL(receiverUrl("https://c-key.example", "console"));
    expect(url.pathname).toBe("/receiver/");
    expect(readReceiverPlace(url.search)).toBe("console");
    expect(readReceiverPlace("")).toBeNull();
    expect(readReceiverPlace("?for=elsewhere")).toBeNull();
  });
});
