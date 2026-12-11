/**
 * 保存が競合したときの突き合わせ (#664)。
 *
 * 別のタブ (や GitHub) で先に保存された版と、手元の編集を、編集元の版を基準に名前ごとに
 * 混ぜる。**どちらの作業も黙って消さない**側に倒れているかを見る。
 */

import { describe, expect, it } from "vitest";

import { mergeSketchFiles } from "../src/scripts/sketch/merge-files";

const BASE = { "index.html": "<html>", "sketch.js": "// base" };

describe("片方だけが変えた名前", () => {
  it("相手が足したファイルは取り込む", () => {
    const result = mergeSketchFiles({
      base: BASE,
      local: { ...BASE, "sketch.js": "// local" },
      remote: { ...BASE, "added.js": "// remote" },
    });
    expect(result.files).toEqual({
      "index.html": "<html>",
      "sketch.js": "// local",
      "added.js": "// remote",
    });
    expect(result.conflicts).toEqual([]);
  });

  it("手元で足したファイルは残す", () => {
    const result = mergeSketchFiles({
      base: BASE,
      local: { ...BASE, "mine.js": "// mine" },
      remote: BASE,
    });
    expect(result.files).toEqual({ ...BASE, "mine.js": "// mine" });
    expect(result.conflicts).toEqual([]);
  });

  it("相手が変えた中身は取り込む", () => {
    const result = mergeSketchFiles({
      base: BASE,
      local: BASE,
      remote: { ...BASE, "sketch.js": "// remote" },
    });
    expect(result.files).toEqual({ ...BASE, "sketch.js": "// remote" });
    expect(result.conflicts).toEqual([]);
  });

  it("相手が消したファイルは、手元で触っていなければ消す", () => {
    const result = mergeSketchFiles({
      base: { ...BASE, "old.js": "// old" },
      local: { ...BASE, "old.js": "// old" },
      remote: BASE,
    });
    expect(result.files).toEqual(BASE);
    expect(result.conflicts).toEqual([]);
  });

  it("手元で消したファイルは、相手が触っていなければ消したまま", () => {
    const result = mergeSketchFiles({
      base: { ...BASE, "old.js": "// old" },
      local: BASE,
      remote: { ...BASE, "old.js": "// old" },
    });
    expect(result.files).toEqual(BASE);
    expect(result.conflicts).toEqual([]);
  });
});

describe("両方が変えた名前", () => {
  it("同じ中身に変えたなら、それにする", () => {
    const result = mergeSketchFiles({
      base: BASE,
      local: { ...BASE, "sketch.js": "// same" },
      remote: { ...BASE, "sketch.js": "// same" },
    });
    expect(result.files).toEqual({ ...BASE, "sketch.js": "// same" });
    expect(result.conflicts).toEqual([]);
  });

  it("違う中身に変えたなら手元を採り、競合として名前を返す", () => {
    const result = mergeSketchFiles({
      base: BASE,
      local: { ...BASE, "sketch.js": "// local" },
      remote: { ...BASE, "sketch.js": "// remote" },
    });
    expect(result.files).toEqual({ ...BASE, "sketch.js": "// local" });
    expect(result.conflicts).toEqual(["sketch.js"]);
  });

  it("同じ名前を両方で違う中身で足したなら手元を採り、競合にする", () => {
    const result = mergeSketchFiles({
      base: BASE,
      local: { ...BASE, "new.js": "// local" },
      remote: { ...BASE, "new.js": "// remote" },
    });
    expect(result.files["new.js"]).toBe("// local");
    expect(result.conflicts).toEqual(["new.js"]);
  });

  it("手元で消し、相手が変えたファイルは相手の中身で残して競合にする", () => {
    // 他人の作業を黙って消さない。要らなければ、見てからもう一度消せばよい。
    const result = mergeSketchFiles({
      base: { ...BASE, "old.js": "// old" },
      local: BASE,
      remote: { ...BASE, "old.js": "// changed" },
    });
    expect(result.files).toEqual({ ...BASE, "old.js": "// changed" });
    expect(result.conflicts).toEqual(["old.js"]);
  });

  it("手元で変え、相手が消したファイルは手元の中身で残して競合にする", () => {
    const result = mergeSketchFiles({
      base: { ...BASE, "old.js": "// old" },
      local: { ...BASE, "old.js": "// edited" },
      remote: BASE,
    });
    expect(result.files).toEqual({ ...BASE, "old.js": "// edited" });
    expect(result.conflicts).toEqual(["old.js"]);
  });
});

describe("編集元の中身が分からない", () => {
  it("手元を採り、相手にしか無い名前を足す (消す側に倒さない)", () => {
    const result = mergeSketchFiles({
      base: null,
      local: { ...BASE, "sketch.js": "// local" },
      remote: { ...BASE, "sketch.js": "// remote", "added.js": "// remote" },
    });
    expect(result.files).toEqual({
      "index.html": "<html>",
      "sketch.js": "// local",
      "added.js": "// remote",
    });
    expect(result.conflicts).toEqual(["sketch.js"]);
  });
});

it("並びは手元のファイルの順を保ち、相手から来た名前は後ろに足す", () => {
  const result = mergeSketchFiles({
    base: BASE,
    local: { "sketch.js": "// base", "index.html": "<html>" },
    remote: { ...BASE, "added.js": "// remote" },
  });
  expect(Object.keys(result.files)).toEqual([
    "sketch.js",
    "index.html",
    "added.js",
  ]);
});

it("`constructor` のような名前も、自前の持ち物として扱う", () => {
  const result = mergeSketchFiles({
    base: BASE,
    local: BASE,
    remote: { ...BASE, constructor: "// remote" },
  });
  expect(result.files.constructor).toBe("// remote");
});
