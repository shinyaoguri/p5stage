import { expect, it } from "vitest";

import { sampleThumbnailKey } from "../../../scripts/samples/plan";
import { thumbnailKey } from "../src/lib/sketches/thumbnail";

it("見本のサムネイルを、本体が読みに行く鍵に置く (#1608)", () => {
  const sample = {
    sketchId: "sketch",
    gistId: "gist",
    revision: "r",
    files: {},
  };
  expect(sampleThumbnailKey(sample)).toBe(thumbnailKey("sketch", "r"));
});
