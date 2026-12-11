import { describe, expect, it } from "vitest";

import {
  GATED_FEATURES,
  SKETCH_ALLOW,
  SKETCH_VIEW_ALLOW,
} from "../src/embedding";

const features = (allow: string): string[] => allow.split("; ");

describe("SKETCH_VIEW_ALLOW (#627)", () => {
  it("閲覧の場面ではカメラ・マイク・MIDI を委譲しない", () => {
    for (const feature of GATED_FEATURES) {
      expect(features(SKETCH_VIEW_ALLOW)).not.toContain(feature);
      // エディタ (と、閲覧者が許した後) は委譲する。
      expect(features(SKETCH_ALLOW)).toContain(feature);
    }
  });

  it("音とセンサー類は閲覧の場面でも委譲したまま", () => {
    expect(features(SKETCH_VIEW_ALLOW)).toEqual(
      features(SKETCH_ALLOW).filter(
        (feature) => !(GATED_FEATURES as readonly string[]).includes(feature)
      )
    );
    expect(features(SKETCH_VIEW_ALLOW)).toContain("autoplay");
  });
});
