import { describe, it, expect } from "vitest";

import {
  collectP5TypeFiles,
  resolveP5PackageDirectory,
} from "../vite/p5-types";
import { collectSections, referenceIndex } from "../vite/p5-reference";
import {
  description,
  fromP5,
  searchReference,
  GLOBAL_TYPES,
} from "../src/scripts/editor/reference-data";
import {
  groupByGenre,
  unknownSections,
} from "../src/scripts/editor/reference-genres";

const packageDirectory = resolveP5PackageDirectory();
const globalTypes = collectP5TypeFiles(packageDirectory).find(
  (file) => file.filePath === GLOBAL_TYPES
)!.content;

describe("p5.js 資料", () => {
  it("global 直下に限り、最初の説明を UTF-16 で引き、同名の宣言を順にまとめる", () => {
    const content = `declare function outside(): void;
declare global {
  interface Window { one():void; }
  /** 🎨 Comment. */
  function one(
    color: string
  ): void;
  /** Next */
  function one(n: number): void;
  function one(n: number): void;
  function one(...mode: (typeof P5.WEBGL | P5.Color)[], n?: number): P5.Color;
  function only(): void;
}`;
    const rows = referenceIndex(content);
    expect(rows.map(([name]) => name)).toEqual(["one", "only"]);
    expect(rows[0]?.[1]).toEqual([
      [[["color", "string"]], "void"],
      [[["n", "number"]], "void"],
      [
        [
          ["...mode", "(WEBGL | p5.Color)[]"],
          ["n?", "number"],
        ],
        "p5.Color",
      ],
    ]);
    expect(description(content, rows[0]![2])).toBe("🎨 Comment.");
    expect(description(content, rows[1]![2])).toBe("");
    expect(searchReference(rows, " ONe ")[0]?.[0]).toBe("one");
    expect(searchReference(rows, "???")).toEqual([]);
  });
  it("補完で使う実データから複数の引数形式と公式リンクを引ける", () => {
    const source = globalTypes;
    const rows = referenceIndex(source);
    expect(rows.length).toBeGreaterThan(400);
    const sin = searchReference(rows, "sin")[0]!;
    expect(sin[0]).toBe("sin");
    expect(sin[1].length).toBeGreaterThan(1);
    expect(description(source, sin[2])).toContain("sine");
    const canvas = searchReference(rows, "createCanvas")[0]!;
    expect(canvas[1].length).toBeGreaterThan(1);
    expect(description(source, canvas[2])).toContain(
      "https://p5js.org/reference/p5/setup/"
    );
  });
  it("定義が無い時と異なる定義元が混ざる時は追従しない", () => {
    const official = { fileName: GLOBAL_TYPES };
    expect(fromP5([official, official])).toBe(true);
    expect(fromP5([official, { fileName: "inmemory://sketch/lib.js" }])).toBe(
      false
    );
    expect(fromP5([])).toBe(false);
    expect(fromP5(undefined)).toBe(false);
  });
});

describe("資料の分類 (#1378)", () => {
  const rows = referenceIndex(globalTypes, collectSections(packageDirectory));
  const genres = groupByGenre(rows);
  const place = (name: string) =>
    genres.flatMap((genre) =>
      genre.sections
        .filter((section) => section.names.includes(name))
        .map((section) => `${genre.id}/${section.label.en}`)
    );

  it("すべての関数が、ちょうど 1 つの分類に入る", () => {
    const names = genres.flatMap((genre) =>
      genre.sections.flatMap((section) => section.names)
    );
    expect(names.sort()).toEqual(rows.map(([name]) => name).sort());
  });
  it("p5 の版を上げて知らない分類が増えたら気づける", () => {
    expect(unknownSections(rows)).toEqual([]);
    // 注記の読み取りが壊れると、ほとんどの関数が「シェーダー」に落ちる。
    expect(rows.filter(([, , , section]) => section).length).toBeGreaterThan(
      350
    );
  });
  it("公式の資料と同じ所に置き、束ねたファイルの注記には引きずられない", () => {
    expect(place("circle")).toEqual(["shape/Primitives"]);
    expect(place("box")).toEqual(["3d/Solids"]);
    expect(place("clear")).toEqual(["color/Setting"]);
    expect(place("updatePixels")).toEqual(["image/Pixels"]);
    expect(place("saveCanvas")).toEqual(["image/Creating and saving"]);
    expect(place("uniformVec2")).toEqual(["shader/Variables"]);
  });
  it("分類の行に添える関数が、その分類にある", () => {
    for (const genre of genres)
      for (const sample of genre.samples)
        expect(place(sample)[0]?.split("/")[0], sample).toBe(genre.id);
  });
});
