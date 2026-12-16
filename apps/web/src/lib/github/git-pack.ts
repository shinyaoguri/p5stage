/**
 * Git の pack (v2) を組む (#980 / ADR 0152)。
 *
 * 複数の版のコミットを 1 回の push で送るための入れ物。**差分圧縮はしない** (#908 の
 * 決定 3): 各オブジェクトを個別に zlib で縮めるだけにする。差分は作る側の処理が重く、
 * 試した範囲 (#908 のコメント) では小さな作品なら個別の圧縮で足りた。大きな作品で
 * 困ったら足す。
 *
 * 書式: https://git-scm.com/docs/gitformat-pack
 */

import {
  concatBytes,
  hexToBytes,
  sha1Hex,
  type Bytes,
  type GitObject,
  type GitObjectType,
} from "./git-objects";

/** pack の中での種類番号。 */
const PACK_TYPE: Readonly<Record<GitObjectType, number>> = {
  commit: 1,
  tree: 2,
  blob: 3,
};

/**
 * 各オブジェクトの頭。種類と展開後の長さを可変長で書く。
 *
 * 1 バイト目は「続きがあるか (1 ビット)・種類 (3 ビット)・長さの下位 4 ビット」、
 * 2 バイト目以降は「続きがあるか・長さの次の 7 ビット」。
 */
function entryHeader(type: GitObjectType, size: number): Uint8Array {
  const bytes: number[] = [];
  let rest = Math.floor(size / 16);
  let byte = (PACK_TYPE[type] << 4) | (size & 0x0f);
  while (rest > 0) {
    bytes.push(byte | 0x80);
    byte = rest & 0x7f;
    rest = Math.floor(rest / 128);
  }
  bytes.push(byte);
  return new Uint8Array(bytes);
}

/** zlib (RFC 1950) で縮める。`CompressionStream("deflate")` は zlib の形を出す。 */
async function deflate(bytes: Bytes): Promise<Bytes> {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

/**
 * オブジェクトを pack にする。同じ SHA は 1 つにまとめる (変わらないファイルの blob は
 * 版ごとに同じ SHA になる)。並びは渡された順で、最初に出たものを残す。
 */
export async function buildGitPack(
  objects: readonly GitObject[]
): Promise<Bytes> {
  const unique = new Map<string, GitObject>();
  for (const object of objects) {
    if (!unique.has(object.sha)) unique.set(object.sha, object);
  }
  const entries = await Promise.all(
    [...unique.values()].map(async (object) =>
      concatBytes([
        entryHeader(object.type, object.body.length),
        await deflate(object.body),
      ])
    )
  );
  const body = concatBytes([
    new TextEncoder().encode("PACK"),
    uint32(2),
    uint32(entries.length),
    ...entries,
  ]);
  // 末尾は手前の全体の SHA-1 (受け手が壊れていないかを確かめる)。
  return concatBytes([body, hexToBytes(await sha1Hex(body))]);
}
