import { describe, expect, it } from "vitest";

import {
  gatedFeatureNames,
  permissionGateLabel,
} from "../src/lib/sketches/permission-gate";

describe("permissionGateLabel (#627)", () => {
  it("1 つなら名前だけ", () => {
    expect(permissionGateLabel(["camera"], "ja")).toBe(
      "この作品にカメラを使わせる"
    );
  });

  it("2 つは「と」でつなぐ", () => {
    expect(permissionGateLabel(["microphone", "camera"], "ja")).toBe(
      "この作品にカメラとマイクを使わせる"
    );
  });

  it("3 つは「・」で並べる。順は決まっている", () => {
    expect(gatedFeatureNames(["midi", "microphone", "camera"], "ja")).toBe(
      "カメラ・マイク・MIDI 機器"
    );
  });

  it("重なりは 1 つにまとめる", () => {
    expect(gatedFeatureNames(["camera", "camera"], "ja")).toBe("カメラ");
  });
});
