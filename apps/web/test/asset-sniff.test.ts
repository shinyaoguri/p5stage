/**
 * 中身と申告された形式の突き合わせ (Phase 3-1)。
 *
 * `Content-Type` は送り手の自己申告でしかない。ここを外すと「png として保存したのに
 * png ではない」作品が作れてしまい、壊れていることに気付くのは**閲覧者が見たとき**に
 * なる。署名の決まっている形式は受け取った時点で弾く。
 */

import { describe, expect, it } from "vitest";

import {
  contentMismatchMessage,
  matchesDeclaredType,
  matchesMotionType,
} from "../src/lib/assets/sniff";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const GIF = new TextEncoder().encode("GIF89a....");
const HTML = new TextEncoder().encode(
  "<!doctype html><script>alert(1)</script>"
);

function riff(form: string): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes.set(new TextEncoder().encode(form), 8);
  return bytes;
}

describe("matchesDeclaredType", () => {
  it("申告どおりの中身を通す", () => {
    expect(matchesDeclaredType("image/png", PNG)).toBe(true);
    expect(matchesDeclaredType("image/jpeg", JPEG)).toBe(true);
    expect(matchesDeclaredType("image/gif", GIF)).toBe(true);
    expect(matchesDeclaredType("image/webp", riff("WEBP"))).toBe(true);
    expect(matchesDeclaredType("audio/wav", riff("WAVE"))).toBe(true);
    expect(
      matchesDeclaredType("audio/ogg", new TextEncoder().encode("OggS...."))
    ).toBe(true);
    expect(
      matchesDeclaredType("model/gltf-binary", new TextEncoder().encode("glTF"))
    ).toBe(true);
  });

  it("画像と偽った HTML を弾く", () => {
    // allowlist だけでは通ってしまう経路。ここが最後の砦。
    expect(matchesDeclaredType("image/png", HTML)).toBe(false);
    expect(matchesDeclaredType("image/jpeg", HTML)).toBe(false);
    expect(matchesDeclaredType("image/gif", HTML)).toBe(false);
    expect(matchesDeclaredType("audio/ogg", HTML)).toBe(false);
  });

  it("形式どうしの取り違えを弾く", () => {
    expect(matchesDeclaredType("image/png", JPEG)).toBe(false);
    expect(matchesDeclaredType("image/webp", riff("WAVE"))).toBe(false);
    expect(matchesDeclaredType("audio/wav", riff("WEBP"))).toBe(false);
  });

  it("短すぎる中身を通さない", () => {
    expect(matchesDeclaredType("image/png", new Uint8Array([0x89]))).toBe(
      false
    );
    expect(matchesDeclaredType("image/png", new Uint8Array())).toBe(false);
  });

  it("MP3 はタグ付きもフレーム同期から始まるものも通す", () => {
    expect(
      matchesDeclaredType("audio/mpeg", new TextEncoder().encode("ID3"))
    ).toBe(true);
    expect(
      matchesDeclaredType("audio/mpeg", new Uint8Array([0xff, 0xfb, 0x90]))
    ).toBe(true);
    expect(
      matchesDeclaredType("audio/mpeg", new Uint8Array([0xff, 0x01, 0x02]))
    ).toBe(false);
  });

  it("フォントは TrueType も OpenType (CFF) も通す", () => {
    // 拡張子と中身の対応は実運用で入れ替わっているので、SFNT なら通す。
    expect(
      matchesDeclaredType("font/ttf", new Uint8Array([0x00, 0x01, 0x00, 0x00]))
    ).toBe(true);
    expect(
      matchesDeclaredType("font/otf", new TextEncoder().encode("OTTO"))
    ).toBe(true);
    expect(matchesDeclaredType("font/otf", HTML)).toBe(false);
  });

  it("署名を持たないテキスト形式は素通しする", () => {
    // 中身の妥当性まで見ると「読めるが仕様外」を弾いて利用者を困らせる。
    const text = new TextEncoder().encode("x,y\n1,2\n");

    expect(matchesDeclaredType("text/csv", text)).toBe(true);
    expect(matchesDeclaredType("text/plain", text)).toBe(true);
    expect(matchesDeclaredType("application/json", text)).toBe(true);
    expect(matchesDeclaredType("model/obj", text)).toBe(true);
    expect(matchesDeclaredType("model/gltf+json", text)).toBe(true);
  });
});

/**
 * STL は p5 の `parseSTL` の判定に揃える (#623)。p5 が読み違える形を通すと、
 * 持ち込めたのに描かれない作品になる。
 */
describe("matchesDeclaredType (STL)", () => {
  const ASCII_STL = [
    "solid tri",
    "facet normal 0 0 1",
    "outer loop",
    "vertex 0 0 0",
    "vertex 1 0 0",
    "vertex 0 1 0",
    "endloop",
    "endfacet",
    "endsolid tri",
  ].join("\n");

  const encode = (text: string) => new TextEncoder().encode(text);

  /** 面の数と大きさの合ったバイナリ STL。`extra` で後ろを伸ばす・縮める。 */
  function binaryStl(header: string, faces: number, extra = 0): Uint8Array {
    const bytes = new Uint8Array(84 + 50 * faces + extra);
    bytes.set(encode(header), 0);
    new DataView(bytes.buffer).setUint32(80, faces, true);
    return bytes;
  }

  const accepts = (bytes: Uint8Array) =>
    matchesDeclaredType("model/stl", bytes);

  it("ASCII STL を通す", () => {
    expect(accepts(encode(ASCII_STL))).toBe(true);
  });

  it("solid の前に 4 バイトまでなら何かあってもよい (BOM など)", () => {
    expect(accepts(encode(`\ufeff${ASCII_STL}`))).toBe(true);
    expect(accepts(encode(`    ${ASCII_STL}`))).toBe(true);
    // 5 バイト目からの solid は p5 も探さない。バイナリとして読まれる。
    expect(accepts(encode(`     ${ASCII_STL}`))).toBe(false);
  });

  it("UTF-8 でない名前を持つ ASCII STL も通す (p5 は置き換えて読む)", () => {
    // 「立」の Shift_JIS。
    const name = new Uint8Array([0x97, 0xa7]);
    const head = encode("solid ");
    const rest = encode(ASCII_STL.slice("solid tri".length));
    const bytes = new Uint8Array(head.length + name.length + rest.length);
    bytes.set(head, 0);
    bytes.set(name, head.length);
    bytes.set(rest, head.length + name.length);
    expect(accepts(bytes)).toBe(true);
  });

  it("大きさが面の数と合うバイナリ STL を通す", () => {
    expect(accepts(binaryStl("exported by CAD", 12))).toBe(true);
    // 面の数は 2 バイト目以降も読む (256 面以上)。
    expect(accepts(binaryStl("exported by CAD", 300))).toBe(true);
  });

  it("大きなバッファの途中を指す配列でも、面の数の位置を取り違えない", () => {
    const stl = binaryStl("exported by CAD", 2);
    const buffer = new Uint8Array(stl.length + 7);
    buffer.set(stl, 7);
    expect(accepts(buffer.subarray(7))).toBe(true);
  });

  it("大きさが面の数と合わないバイナリは弾く", () => {
    expect(accepts(binaryStl("exported by CAD", 12, -1))).toBe(false);
    expect(accepts(binaryStl("exported by CAD", 12, 1))).toBe(false);
  });

  it("短すぎる中身を弾く", () => {
    expect(accepts(new Uint8Array())).toBe(false);
    expect(accepts(encode("soli"))).toBe(false);
    // 面の数まで届かない長さ。
    expect(accepts(binaryStl("exported by CAD", 0).subarray(0, 83))).toBe(
      false
    );
  });

  it("別の形式の中身を弾く", () => {
    expect(accepts(PNG)).toBe(false);
    expect(accepts(HTML)).toBe(false);
  });

  it("solid で始まるバイナリは弾き、書き出し直しを促す", () => {
    const bytes = binaryStl("solid exported by CAD", 12);
    expect(accepts(bytes)).toBe(false);
    expect(contentMismatchMessage("model/stl", bytes)).toContain(
      "書き出し直してください"
    );
  });

  it("ほかの断り方では、形式の名前だけを言う", () => {
    const generic = "model/stl として読める中身ではありません";
    expect(
      contentMismatchMessage("model/stl", binaryStl("exported by CAD", 12, 1))
    ).toBe(generic);
    // solid で始まっていても、バイナリ STL の大きさでなければ書き出し直しは促さない。
    expect(contentMismatchMessage("model/stl", binaryStl("solid", 12, 1))).toBe(
      generic
    );
    expect(contentMismatchMessage("image/png", HTML)).toBe(
      "image/png として読める中身ではありません"
    );
  });
});

describe("matchesMotionType (ADR 0042)", () => {
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  const mp4 = new Uint8Array([0, 0, 0, 0x20, ...ascii("ftypisom")]);
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86]);

  it("MP4 は先頭の箱が ftyp", () => {
    expect(matchesMotionType("video/mp4", mp4)).toBe(true);
    expect(matchesMotionType("video/mp4", webm)).toBe(false);
  });

  it("WebM は EBML の先頭", () => {
    expect(matchesMotionType("video/webm", webm)).toBe(true);
    expect(matchesMotionType("video/webm", mp4)).toBe(false);
  });

  it("短すぎる中身は通さない", () => {
    expect(matchesMotionType("video/mp4", new Uint8Array([0, 0, 0]))).toBe(
      false
    );
    expect(matchesMotionType("video/webm", new Uint8Array())).toBe(false);
  });
});
