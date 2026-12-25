/**
 * 複数の版をまとめた組の形式 (#913 / ADR 0913)。
 *
 * - 詰めた版は、どれも元の中身のまま取り出せる
 * - 壊れた組は開けない。一部だけ・違う中身を返すことは無い
 * - 32 KB を超えるファイルでも、前の版と同じ部分が縮む
 */

import { gzipSync } from "node:zlib";

import type { SketchFiles } from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import { decodePack, encodePack } from "../src/lib/sketches/revision-pack";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const pack = (...versions: SketchFiles[]) =>
  encodePack(versions.map((files, index) => ({ revision: sha(index), files })));

/** 決まった並びの疑似乱数で作る、同じ行の少ないコード。 */
function code(bytes: number, seed: number): string[] {
  let state = seed;
  const next = () => (state = (state * 48_271) % 2_147_483_647);
  const lines: string[] = [];
  for (let size = 0; size < bytes; size += lines.at(-1)!.length + 1) {
    lines.push(`circle(${next()}, ${next()}, ${next() % 97});`);
  }
  return lines;
}

/** 先頭の近くの 1 行だけを変えていく 6 版。 */
const tweaked = (bytes: number): SketchFiles[] =>
  Array.from({ length: 6 }, (_, n) => ({
    "index.html": "<!doctype html>\n",
    "sketch.js": [`let n = ${n};`, ...code(bytes, 1)].join("\n"),
  }));

describe("組に詰めて取り出す", () => {
  it("ファイルの増減・同じ中身の往復・日本語・空・BOM・改行をそのまま戻す", async () => {
    const a = { "index.html": "<p>こんにちは🎨</p>\r\n", "a.js": "" };
    const versions: SketchFiles[] = [
      a,
      { ...a, "a.js": "\uFEFF// B\n", "増えた.txt": "x" },
      a,
      { "index.html": "x".repeat(8 * 1024), "a.js": "あ".repeat(10_000) },
      { "index.html": "x".repeat(8 * 1024 + 1) },
    ];
    const opened = await decodePack(await pack(...versions));
    expect([...opened!.keys()]).toEqual(versions.map((_, n) => sha(n)));
    expect([...opened!.values()]).toEqual(versions);
  });

  it("名前が組み込みの名前と同じファイルも混ざらない", async () => {
    const files = JSON.parse(
      '{"index.html":"a","constructor":"b","toString":"c"}'
    ) as SketchFiles;
    const opened = await decodePack(await pack(files));
    expect(opened!.get(sha(0))).toEqual(files);
  });

  it("大きなファイルでも、版の順につなぐより小さくなる", async () => {
    const versions = tweaked(60_000);
    const packed = await pack(...versions);
    expect([...(await decodePack(packed))!.values()]).toEqual(versions);
    const inOrder = gzipSync(JSON.stringify(versions));
    expect(packed.length).toBeLessThan(inOrder.length / 3);
  });
});

describe("壊れた組", () => {
  it("どの位置のバイトが変わっても、開けないか、元と同じ中身になる", async () => {
    const versions = tweaked(400);
    const packed = await pack(...versions);
    for (let at = 0; at < packed.length; at += 1) {
      const broken = packed.slice();
      broken[at] = (broken[at] as number) ^ 0x10;
      const opened = await decodePack(broken);
      // gzip の見出しの時刻のように、中身に関わらないバイトは変わっても開ける。
      if (opened !== null) expect([...opened.values()]).toEqual(versions);
    }
  });

  it("途中で切れた組・別のものは開けない", async () => {
    const packed = await pack(...tweaked(400));
    expect(await decodePack(packed.subarray(0, packed.length - 9))).toBeNull();
    expect(await decodePack(new Uint8Array())).toBeNull();
    for (const plain of [
      "",
      "{}\n",
      "null\n",
      '{"v":2,"texts":[],"versions":[]}\n',
      '{"v":1,"texts":[3],"versions":[]}\nab',
      '{"v":1,"texts":[1],"versions":[]}\nab',
      '{"v":1,"texts":[1],"versions":[{"revision":"a","files":{"index.html":1}}]}\na',
    ]) {
      expect(await decodePack(gzipSync(plain))).toBeNull();
    }
  });
});
