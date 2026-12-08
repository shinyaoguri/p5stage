/**
 * 版どうしのコードの差分 (#275 / ADR 0057)。
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_DIFF_LIMITS,
  diffSketchFiles,
  type FileDiff,
} from "../src/lib/sketches/diff";

/** 差分の行を `+3 text` / `-2 text` / ` 1 text` の形に崩して比べやすくする。 */
function linesOf(diff: FileDiff | undefined): string[] {
  if (diff?.kind !== "lines") throw new Error(`lines ではない: ${diff?.kind}`);
  return diff.hunks.flatMap((hunk) =>
    hunk.lines.map((line) => {
      if (line.kind === "added") return `+${line.newNumber} ${line.text}`;
      if (line.kind === "removed") return `-${line.oldNumber} ${line.text}`;
      return ` ${line.oldNumber}/${line.newNumber} ${line.text}`;
    })
  );
}

const numbered = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => `line${from + i}`).join(
    "\n"
  ) + "\n";

describe("ファイルの突き合わせ", () => {
  it("足した・消した・変えたファイルを並べ、変わらないファイルは並べない", () => {
    const diffs = diffSketchFiles(
      { "sketch.js": "a\n", "old.js": "x\n", "same.js": "s\n" },
      { "sketch.js": "b\n", "new.js": "y\n", "same.js": "s\n" }
    );
    expect(diffs.map((diff) => [diff.name, diff.change])).toEqual([
      ["sketch.js", "modified"],
      ["new.js", "added"],
      ["old.js", "removed"],
    ]);
  });

  it("並べ方は作品ページと同じ (既定の 3 ファイルが先、残りは名前順)", () => {
    const diffs = diffSketchFiles(
      {},
      { "z.js": "1", "a.js": "1", "sketch.js": "1", "index.html": "1" }
    );
    expect(diffs.map((diff) => diff.name)).toEqual([
      "index.html",
      "sketch.js",
      "a.js",
      "z.js",
    ]);
  });

  it("足したファイルは全行が +、消したファイルは全行が -", () => {
    const [added] = diffSketchFiles({}, { "a.js": "p\nq\n" });
    expect(linesOf(added)).toEqual(["+1 p", "+2 q"]);
    expect(added).toMatchObject({ added: 2, removed: 0 });
    const [removed] = diffSketchFiles({ "a.js": "p\nq\n" }, {});
    expect(linesOf(removed)).toEqual(["-1 p", "-2 q"]);
    expect(removed).toMatchObject({ added: 0, removed: 2 });
  });

  it("空のファイルを足しても並べる (差分の行は無い)", () => {
    const [diff] = diffSketchFiles({}, { "a.js": "" });
    expect(diff).toMatchObject({ change: "added", kind: "lines", hunks: [] });
  });

  it("同じ中身なら何も返さない", () => {
    expect(diffSketchFiles({ "a.js": "x" }, { "a.js": "x" })).toEqual([]);
  });
});

describe("行の差分", () => {
  it("変えた行の前後 3 行を添え、旧と新の行番号を振る", () => {
    const before = numbered(1, 10);
    const after = before.replace("line5\n", "LINE5\n");
    const [diff] = diffSketchFiles(
      { "sketch.js": before },
      { "sketch.js": after }
    );
    expect(linesOf(diff)).toEqual([
      " 2/2 line2",
      " 3/3 line3",
      " 4/4 line4",
      "-5 line5",
      "+5 LINE5",
      " 6/6 line6",
      " 7/7 line7",
      " 8/8 line8",
    ]);
    expect(diff).toMatchObject({ added: 1, removed: 1 });
  });

  it("行を足すと、後ろの行の新しい番号がずれる", () => {
    const before = numbered(1, 4);
    const after = before.replace("line2\n", "line2\nadded\n");
    const [diff] = diffSketchFiles({ "a.js": before }, { "a.js": after });
    expect(linesOf(diff)).toEqual([
      " 1/1 line1",
      " 2/2 line2",
      "+3 added",
      " 3/4 line3",
      " 4/5 line4",
    ]);
  });

  it("離れた 2 か所の変更は別の hunk にする", () => {
    const before = numbered(1, 30);
    const after = before
      .replace("line2\n", "LINE2\n")
      .replace("line28\n", "LINE28\n");
    const [diff] = diffSketchFiles({ "a.js": before }, { "a.js": after });
    expect(diff?.kind === "lines" && diff.hunks.length).toBe(2);
    expect(diff?.kind === "lines" && diff.hunks[1]?.oldStart).toBe(25);
  });

  it("末尾の改行が無い行にはフラグを付ける", () => {
    const [diff] = diffSketchFiles({ "a.js": "x\ny" }, { "a.js": "x\ny\n" });
    expect(linesOf(diff)).toEqual([" 1/1 x", "-2 y", "+2 y"]);
    if (diff?.kind !== "lines") throw new Error("lines ではない");
    const flags = diff.hunks[0]?.lines.map((line) => line.noNewlineAtEnd);
    expect(flags).toEqual([false, true, false]);
  });

  it("CRLF の \\r は行の中身に残さない", () => {
    const [diff] = diffSketchFiles(
      { "a.js": "a\r\nb\r\n" },
      { "a.js": "a\r\nc\r\n" }
    );
    expect(linesOf(diff)).toEqual([" 1/1 a", "-2 b", "+2 c"]);
  });
});

describe("上限", () => {
  const limits = { maxLines: 5, maxBytes: 100, maxFiles: 2 };

  it("既定の上限は 5,000 行・200 KB・50 ファイル", () => {
    expect(DEFAULT_DIFF_LIMITS).toEqual({
      maxLines: 5_000,
      maxBytes: 200 * 1024,
      maxFiles: 50,
    });
  });

  it("片側が行数の上限を超えたら組まない (ちょうどは組む)", () => {
    const five = "1\n2\n3\n4\n5";
    const six = "1\n2\n3\n4\n5\n6";
    expect(diffSketchFiles({}, { "a.js": five }, limits)[0]?.kind).toBe(
      "lines"
    );
    expect(diffSketchFiles({}, { "a.js": six }, limits)[0]).toEqual({
      name: "a.js",
      change: "added",
      kind: "too-large",
    });
    // 前の版だけが大きくても組まない。
    expect(
      diffSketchFiles({ "a.js": six }, { "a.js": "1" }, limits)[0]?.kind
    ).toBe("too-large");
  });

  it("片側が大きさの上限を超えたら組まない (UTF-8 のバイト数で数える)", () => {
    expect(
      diffSketchFiles({}, { "a.js": "a".repeat(100) }, limits)[0]?.kind
    ).toBe("lines");
    // 34 文字でも、UTF-8 では 102 バイト。
    expect(
      diffSketchFiles({}, { "a.js": "あ".repeat(34) }, limits)[0]?.kind
    ).toBe("too-large");
  });

  it("組むファイルの数を超えた分は、名前と変わり方だけを並べる", () => {
    const diffs = diffSketchFiles(
      {},
      { "a.js": "1", "b.js": "1", "c.js": "1", "d.js": "1" },
      limits
    );
    expect(diffs.map((diff) => [diff.name, diff.kind])).toEqual([
      ["a.js", "lines"],
      ["b.js", "lines"],
      ["c.js", "omitted"],
      ["d.js", "omitted"],
    ]);
  });
});
