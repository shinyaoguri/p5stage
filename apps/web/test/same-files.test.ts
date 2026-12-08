/**
 * 実行した中身と保存した中身が同じかの判定 (#334)。
 *
 * サムネイルは「最後に実行した中身」の画像なので、それが「その保存が送った中身」と
 * 違えば、その版の顔にならない。ここが偽にすべきときに真を返すと、保存した版と
 * 違う画像が作品のサムネイルとして残る。
 */

import { describe, expect, it } from "vitest";

import { sameSketchFiles } from "../src/scripts/sketch/same-files";

const FILES = {
  "index.html": "<!doctype html>",
  "sketch.js": "background(255, 0, 0);",
};

describe("sameSketchFiles", () => {
  it("名前と中身がすべて同じなら同じ", () => {
    expect(sameSketchFiles(FILES, { ...FILES })).toBe(true);
  });

  it("並びが違うだけなら同じ (ファイルは名前で引かれ、並びに意味が無い)", () => {
    const reordered = {
      "sketch.js": FILES["sketch.js"],
      "index.html": FILES["index.html"],
    };
    expect(sameSketchFiles(FILES, reordered)).toBe(true);
  });

  it("実行した後に書き換えた中身は違う (#334 の再現)", () => {
    expect(
      sameSketchFiles(FILES, {
        ...FILES,
        "sketch.js": "background(0, 0, 255);",
      })
    ).toBe(false);
  });

  it("ファイルが増えた・減ったら違う", () => {
    expect(sameSketchFiles(FILES, { ...FILES, "style.css": "" })).toBe(false);
    expect(sameSketchFiles({ ...FILES, "style.css": "" }, FILES)).toBe(false);
  });

  it("同じ数でも名前が入れ替わっていたら違う", () => {
    expect(
      sameSketchFiles(FILES, {
        "index.html": FILES["index.html"],
        "main.js": FILES["sketch.js"],
      })
    ).toBe(false);
  });

  it("空の中身と、無いファイルを取り違えない", () => {
    expect(sameSketchFiles({ "a.js": "" }, { "b.js": "" })).toBe(false);
  });
});
