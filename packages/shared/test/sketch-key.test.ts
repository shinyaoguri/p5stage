import { describe, expect, it } from "vitest";

import { envelope, parseHostMessage, type SketchKey } from "../src/index";

const key: SketchKey = {
  key: "g",
  code: "KeyG",
  keyCode: 71,
  shiftKey: false,
  repeat: false,
};

describe("作品へ渡すキー (#873)", () => {
  it("押した・離したを読み、知らない項目は落とす", () => {
    for (const phase of ["down", "up"] as const) {
      expect(
        parseHostMessage(
          envelope({ type: "key", phase, key: { ...key, extra: 1 } } as never)
        )
      ).toEqual({ type: "key", phase, key });
    }
  });

  it.each([
    { phase: "press", key },
    { phase: "down", key: null },
    { phase: "down", key: { ...key, key: "" } },
    { phase: "down", key: { ...key, keyCode: "71" } },
    { phase: "down", key: { ...key, repeat: undefined } },
  ])("形の違うものは読まない: %j", (message) => {
    expect(
      parseHostMessage(envelope({ type: "key", ...message } as never))
    ).toBeNull();
  });
});
