import { describe, expect, it } from "vitest";

import {
  MAX_ZIP_BYTES,
  estimateZipBytes,
  zipStream,
  type ZipEntry,
} from "../src/lib/archive/zip";
import { collect, readZip } from "./helpers/read-zip";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 2026-12-21T03:04:06Z */
const MODIFIED_AT = Date.UTC(2026, 11, 21, 3, 4, 6);

function text(name: string, body: string): ZipEntry {
  return { name, kind: "deflate", data: encoder.encode(body) };
}

/** 中身を `chunks` 個に分けて流す、大きさの分かった項目。 */
function stored(name: string, data: Uint8Array, chunks = 1): ZipEntry {
  return {
    name,
    kind: "store",
    size: data.length,
    open: async () => {
      const step = Math.ceil(data.length / chunks) || 1;
      let at = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (at >= data.length) {
            controller.close();
            return;
          }
          controller.enqueue(data.slice(at, at + step));
          at += step;
        },
      });
    },
  };
}

function bytesOf(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed;
  for (let i = 0; i < length; i += 1) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

describe("zipStream", () => {
  it("テキストは deflate、素材は store で、往復して中身と CRC が合う", async () => {
    const image = bytesOf(70_000, 7);
    const zip = await collect(
      zipStream(
        [
          text(
            "作品/index.html",
            "<!doctype html>\n<script src=sketch.js></script>\n"
          ),
          text(
            "作品/sketch.js",
            "function draw() {\n  circle(50, 50, 20);\n}\n".repeat(50)
          ),
          stored("作品/cat.png", image, 9),
        ],
        MODIFIED_AT
      )
    );

    const entries = readZip(zip);
    expect(entries.map((e) => [e.name, e.method])).toEqual([
      ["作品/index.html", 8],
      ["作品/sketch.js", 8],
      ["作品/cat.png", 0],
    ]);
    expect(decoder.decode(entries[1]!.data)).toContain("circle(50, 50, 20);");
    expect(entries[2]!.data).toEqual(image);
    expect(entries.every((e) => e.unixTime === MODIFIED_AT / 1000)).toBe(true);
  });

  it("中身が空の項目も置ける (store・deflate とも)", async () => {
    const zip = await collect(
      zipStream(
        [text("a/empty.txt", ""), stored("a/empty.bin", new Uint8Array())],
        MODIFIED_AT
      )
    );
    const entries = readZip(zip);
    expect(entries.map((e) => [e.name, e.data.length])).toEqual([
      ["a/empty.txt", 0],
      ["a/empty.bin", 0],
    ]);
  });

  it("項目が無くても読める ZIP になる", async () => {
    expect(readZip(await collect(zipStream([], MODIFIED_AT)))).toEqual([]);
  });

  it("宣言した大きさと流れてきた大きさが違えば、ストリームを失敗させる", async () => {
    const honest = stored("a/b.png", bytesOf(10, 1));
    if (honest.kind !== "store") throw new Error("store の項目のはず");
    const liar: ZipEntry = { ...honest, size: 11 };
    await expect(collect(zipStream([liar], MODIFIED_AT))).rejects.toThrow(
      /大きさ/
    );
  });

  it("同じ名前を 2 度置かない", () => {
    expect(() =>
      zipStream([text("a/x.js", "1"), text("a/x.js", "2")], MODIFIED_AT)
    ).toThrow(/同じ名前/);
  });

  it("流しながら受けた項目も同じ書式になり、項目ごとの時刻を持てる (#1226)", async () => {
    async function* entries() {
      yield { ...text("a/1.js", "1"), modifiedAt: MODIFIED_AT - 60_000 };
      yield text("a/2.js", "2");
    }
    const zip = readZip(await collect(zipStream(entries(), MODIFIED_AT)));
    expect(zip.map((e) => [e.name, e.unixTime])).toEqual([
      ["a/1.js", MODIFIED_AT / 1000 - 60],
      ["a/2.js", MODIFIED_AT / 1000],
    ]);
  });

  it("流しながら受けた項目でも、同じ名前を 2 度置かない (#1226)", async () => {
    async function* entries() {
      yield text("a/x.js", "1");
      yield text("a/x.js", "2");
    }
    await expect(collect(zipStream(entries(), MODIFIED_AT))).rejects.toThrow(
      /同じ名前/
    );
  });
});

describe("estimateZipBytes", () => {
  it("素材の大きさとテキストの長さ、頭と目次の分を足した上限を返す", () => {
    const estimate = estimateZipBytes([
      text("a/index.html", "x".repeat(100)),
      stored("a/cat.png", bytesOf(1000, 3)),
    ]);
    expect(estimate).toBeGreaterThan(1100);
    expect(estimate).toBeLessThan(1100 + 1000);
  });

  it("4GB を超える組み合わせは上限を超えると分かる", () => {
    const huge: ZipEntry = {
      name: "a/huge.bin",
      kind: "store",
      size: MAX_ZIP_BYTES,
      open: async () => new ReadableStream(),
    };
    expect(estimateZipBytes([huge])).toBeGreaterThan(MAX_ZIP_BYTES);
  });
});
