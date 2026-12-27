import { describe, expect, it } from "vitest";

import { revisionBack, workFeatures } from "../src/lib/stats/work-features";

const of = (files: Record<string, string>, revisions = 1, remix = false) =>
  workFeatures({ files, revisions, remix });

describe("作品の特徴の区間 (#1342)", () => {
  it("空行を除いた行数とファイル数を数え、素材の一覧はコードに入れない", () => {
    const files = {
      "sketch.js": "a\n\n".repeat(49),
      "index.html": "b",
      "assets.json": "{}\n".repeat(500),
    };
    expect(of(files)).toMatchObject({
      lines: "50-99",
      files: "2-4",
      assets: "some",
    });
    expect(of({ "sketch.js": "a" })).toMatchObject({
      lines: "0-49",
      files: "1",
      assets: "none",
    });
  });

  it.each([
    ["createCanvas(400, 400);", "2d"],
    ["createCanvas(windowWidth, windowHeight, WEBGL);", "webgl"],
    ["createCanvas(\n  400,\n  400,\n  WEBGL2\n);", "webgl"],
    ["createCanvas(1, 1); // WEBGL は使わない", "2d"],
    ["noCanvas();", "unknown"],
  ])("%s は %s", (code, renderer) => {
    expect(of({ "sketch.js": code }).renderer).toBe(renderer);
  });

  it("履歴の数と、最新からの隔たりを区間にする", () => {
    expect([1, 2, 9, 10, 49, 50].map((n) => of({}, n).history)).toEqual([
      "1",
      "2-9",
      "2-9",
      "10-49",
      "10-49",
      "50-",
    ]);
    expect([0, 1, 2, 4, 5, 9, 10, 50].map(revisionBack)).toEqual([
      "latest",
      "1",
      "2-4",
      "2-4",
      "5-9",
      "5-9",
      "10-49",
      "50-",
    ]);
    expect(of({}, 1, true).origin).toBe("remix");
  });
});
