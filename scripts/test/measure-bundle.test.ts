/**
 * `measure-bundle.mjs` (#18) の数え方。
 *
 * 表を出す部分は人が読むもので、ここでは前後を比べるための純粋な部分 — ハッシュを
 * 落とした名前・並べ方と合計・前回との差 — と、大きさの書き方 (単位) を見る。
 */

import { describe, expect, it } from "vitest";

import {
  compare,
  kib,
  signedKib,
  stableName,
  summarize,
  // @ts-expect-error -- JS のスクリプト (型定義を持たない)。
} from "../measure-bundle.mjs";

describe("stableName", () => {
  it("版ごとに変わるハッシュを落とす", () => {
    expect(stableName("ts.worker-DvEKW8Yk.js")).toBe("ts.worker.js");
    expect(
      stableName("edit.astro_astro_type_script_index_0_lang.D2FELMjp.js")
    ).toBe("edit.astro_astro_type_script_index_0_lang.js");
    expect(stableName("_virtual_p5-types.BAzPD_p9.js")).toBe(
      "_virtual_p5-types.js"
    );
  });

  it("ハッシュの無い名前はそのまま", () => {
    expect(stableName("runner.js")).toBe("runner.js");
  });
});

describe("summarize", () => {
  it("gzip の大きい順に並べ、合計を付ける", () => {
    const summary = summarize([
      { name: "a.js", raw: 10, gzip: 3 },
      { name: "b.js", raw: 50, gzip: 20 },
      { name: "c.js", raw: 30, gzip: 3 },
    ]);
    expect(summary.chunks.map((chunk: { name: string }) => chunk.name)).toEqual(
      ["b.js", "a.js", "c.js"]
    );
    expect(summary.total).toEqual({ raw: 90, gzip: 26 });
  });
});

describe("compare", () => {
  it("ハッシュが変わっても同じチャンクとして突き合わせ、差のあるものだけを大きい順に出す", () => {
    const before = [
      { name: "edit-AAAAAAAA.js", gzip: 1000 },
      { name: "ts.worker-BBBBBBBB.js", gzip: 1400 },
      { name: "same-CCCCCCCC.js", gzip: 5 },
    ];
    const after = [
      { name: "edit-DDDDDDDD.js", gzip: 700 },
      { name: "ts.worker-EEEEEEEE.js", gzip: 1450 },
      { name: "same-FFFFFFFF.js", gzip: 5 },
      { name: "new-GGGGGGGG.js", gzip: 10 },
    ];
    expect(compare(before, after)).toEqual([
      { name: "edit.js", before: 1000, after: 700, delta: -300 },
      { name: "ts.worker.js", before: 1400, after: 1450, delta: 50 },
      { name: "new.js", before: 0, after: 10, delta: 10 },
    ]);
  });
});

describe("kib", () => {
  // 1,024 で割るので単位は KiB (#1007)。`measure-entry.mjs` も同じ書き方を使う。
  it("1,024 バイトを 1 KiB として小数 1 桁で書く", () => {
    expect(kib(1024)).toBe("1.0 KiB");
    expect(kib(1_112_320)).toBe("1086.3 KiB");
  });

  it("差には増えたときだけ + を付ける", () => {
    expect(signedKib(1536)).toBe("+1.5 KiB");
    expect(signedKib(-1536)).toBe("-1.5 KiB");
    expect(signedKib(0)).toBe("0.0 KiB");
  });
});
