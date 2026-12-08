import { describe, expect, it } from "vitest";

import { pickRecorderType, recordingSize } from "../client/src/record-plan";

describe("pickRecorderType", () => {
  it("MP4 を先に選ぶ", () => {
    expect(pickRecorderType(() => true)).toBe("video/mp4;codecs=avc1");
  });

  it("MP4 を録れなければ WebM", () => {
    expect(pickRecorderType((type) => type.startsWith("video/webm"))).toBe(
      "video/webm;codecs=vp8"
    );
  });

  it("どれも録れなければ null", () => {
    expect(pickRecorderType(() => false)).toBeNull();
  });
});

describe("recordingSize", () => {
  it("長辺を 480 に収め、縦横比を保つ", () => {
    expect(recordingSize(800, 600)).toEqual({ width: 480, height: 360 });
  });

  it("両辺を偶数にする (H.264 は奇数の寸法を受けないことがある)", () => {
    expect(recordingSize(401, 301)).toEqual({ width: 400, height: 300 });
  });

  it("小さい画像は拡大しない", () => {
    expect(recordingSize(200, 100)).toEqual({ width: 200, height: 100 });
  });

  it("1px に潰れても 2 は残す", () => {
    expect(recordingSize(100000, 10)).toEqual({ width: 480, height: 2 });
  });

  it("描けない大きさは null", () => {
    expect(recordingSize(0, 10)).toBeNull();
  });
});
