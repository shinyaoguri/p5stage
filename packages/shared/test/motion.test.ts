import { describe, expect, it } from "vitest";

import {
  baseMime,
  formatMotionRef,
  isMotionMime,
  motionPath,
  parseMotionRef,
} from "../src/motion";

const REV = "0123456789abcdef0123456789abcdef01234567";

describe("isMotionMime / baseMime", () => {
  it("MP4 と WebM だけを受ける", () => {
    expect(isMotionMime("video/mp4")).toBe(true);
    expect(isMotionMime("video/webm")).toBe(true);
    expect(isMotionMime("video/quicktime")).toBe(false);
    expect(isMotionMime("image/png")).toBe(false);
    expect(isMotionMime("video/webm;codecs=vp8")).toBe(false);
  });

  it("パラメータを落として小文字にする", () => {
    expect(baseMime("video/webm;codecs=vp8,opus")).toBe("video/webm");
    expect(baseMime(" Video/MP4 ; codecs=avc1")).toBe("video/mp4");
  });
});

describe("formatMotionRef / parseMotionRef", () => {
  it("format と parse のラウンドトリップで元に戻る", () => {
    for (const mime of ["video/mp4", "video/webm"] as const) {
      const ref = { revision: REV, mime };
      expect(parseMotionRef(formatMotionRef(ref))).toEqual(ref);
    }
  });

  it("配信のファイル名と同じ形", () => {
    expect(formatMotionRef({ revision: REV, mime: "video/webm" })).toBe(
      `${REV}.webm`
    );
  });

  it("撮影の印の付いた識別子も読む (ADR 0134)", () => {
    const ref = { revision: `${REV}~m1x2y3z4ab`, mime: "video/mp4" } as const;
    expect(formatMotionRef(ref)).toBe(`${REV}~m1x2y3z4ab.mp4`);
    expect(parseMotionRef(formatMotionRef(ref))).toEqual(ref);
    expect(parseMotionRef(`${REV}~AB.mp4`)).toBeNull();
    expect(parseMotionRef(`${REV}~.webm`)).toBeNull();
  });

  it("形が違えば null", () => {
    expect(parseMotionRef(null)).toBeNull();
    expect(parseMotionRef(REV)).toBeNull();
    expect(parseMotionRef(`${REV}.png`)).toBeNull();
    expect(parseMotionRef(`${REV}.MP4`)).toBeNull();
    expect(parseMotionRef("../x.mp4")).toBeNull();
    expect(parseMotionRef(".webm")).toBeNull();
  });
});

describe("motionPath", () => {
  it("静止画の兄弟 (鍵は作品とリビジョン)", () => {
    expect(motionPath("abc123", { revision: REV, mime: "video/mp4" })).toBe(
      `/t/abc123/${REV}.mp4`
    );
  });
});
