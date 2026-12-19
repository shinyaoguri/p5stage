import { describe, it, expect } from "vitest";

import {
  collectP5TypeFiles,
  resolveP5PackageDirectory,
} from "../vite/p5-types";
import { referenceIndex } from "../vite/p5-reference";
import {
  description,
  fromP5,
  searchReference,
  GLOBAL_TYPES,
} from "../src/scripts/editor/reference-data";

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
  function only(): void;
}`;
    const rows = referenceIndex(content);
    expect(rows.map(([name]) => name)).toEqual(["one", "only"]);
    expect(rows[0]?.[1]).toEqual([
      "function one( color: string ): void;",
      "function one(n: number): void;",
    ]);
    expect(description(content, rows[0]![2])).toBe("🎨 Comment.");
    expect(description(content, rows[1]![2])).toBe("");
    expect(searchReference(rows, " ONe ")[0]?.[0]).toBe("one");
    expect(searchReference(rows, "???")).toEqual([]);
  });
  it("補完で使う実データから複数の引数形式と公式リンクを引ける", () => {
    const source = collectP5TypeFiles(resolveP5PackageDirectory()).find(
      (file) => file.filePath === GLOBAL_TYPES
    )!.content;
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
