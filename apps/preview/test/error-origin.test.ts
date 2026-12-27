import { describe, expect, it } from "vitest";
import { locateError, parseRawError } from "../client/src/error-origin";

const BASE = "https://preview.example/runner/files/abc/2/";
const FILES = new Map([
  [`${BASE}sketch.js`, "sketch.js"],
  [`${BASE}lib/my%23ball.js`, "lib/my#ball.js"],
  ["blob:https://preview.example/1f-2e", "blob.js"],
]);
const raw = (stack: string, event = {}) => ({
  summary: "ReferenceError: radiuss is not defined",
  stack,
  url: "",
  line: 0,
  column: 0,
  ...event,
});
const at = (file: string, line: number, column: number) => ({
  summary: "ReferenceError: radiuss is not defined",
  location: { file, line, column },
});

describe("locateError (#1294)", () => {
  it("Chrome のスタックから、作者のいちばん内側の呼び出しを選ぶ", () => {
    const stack = `ReferenceError: radiuss is not defined
    at n.circle (https://cdn.example/p5.min.js:2:99)
    at draw (${BASE}sketch.js:7:11)
    at https://cdn.example/p5.min.js:2:6189
    at async t._draw (https://cdn.example/p5.min.js:2:1)`;
    expect(locateError(raw(stack), FILES)).toEqual(at("sketch.js", 7, 11));
  });

  it("関数名の無い行・記号のある名前・blob の URL も読む", () => {
    for (const [line, file] of [
      [`    at ${BASE}lib/my%23ball.js:3:5`, "lib/my#ball.js"],
      ["    at draw (blob:https://preview.example/1f-2e:3:5)", "blob.js"],
      [
        "    at async Promise.all (index 0)\n    at new Ball (" +
          `${BASE}sketch.js:3:5)`,
        "sketch.js",
      ],
    ] as const) {
      expect(locateError(raw(`Error: x\n${line}`), FILES)).toEqual(
        at(file, 3, 5)
      );
    }
  });

  it("Firefox と Safari のスタックも読む", () => {
    const stack = `circle@https://cdn.example/p5.min.js:2:99\ndraw@${BASE}sketch.js:7:11\n`;
    expect(locateError(raw(stack), FILES)).toEqual(at("sketch.js", 7, 11));
  });

  it("構文エラーは、イベントの URL と行を使う", () => {
    expect(
      locateError(
        raw("SyntaxError: missing )", {
          url: `${BASE}sketch.js`,
          line: 2,
          column: 4,
        }),
        FILES
      )
    ).toEqual(at("sketch.js", 2, 4));
  });

  it("作者のファイルに辿り着かなければ、場所を付けない", () => {
    const stack = `Error: x
    at about:srcdoc:12:3
    at draw (https://cdn.example/sketch.js:7:11)`;
    expect(
      locateError(raw(stack, { url: "about:srcdoc", line: 12 }), FILES).location
    ).toBeNull();
  });
});

describe("parseRawError", () => {
  it("形の違う値を捨て、欠けた項目は空にする", () => {
    expect(parseRawError(null)).toBeNull();
    expect(parseRawError({ summary: 1 })).toBeNull();
    expect(parseRawError({ summary: "x", stack: 3, line: "7" })).toEqual({
      summary: "x",
      stack: "",
      url: "",
      line: 0,
      column: 0,
    });
  });
});
