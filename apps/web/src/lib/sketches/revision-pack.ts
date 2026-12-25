/**
 * 複数の版を 1 つにまとめた組の形式 (#913 / ADR 0913)。
 *
 * 続けて実行した版は、ほとんど同じ中身が並ぶ。同じ中身のファイルは 1 回だけ持ち、残りを
 * `STRIPE_BYTES` ずつ交互に並べてから gzip する。gzip が見返せるのは直前の 32 KB までなので、版の順に
 * つなぐと、32 KB を超えるファイルでは前の版と同じ部分を見つけられない。
 *
 * 縮める前の並びは次のとおり。
 *
 *     {"v":1,"texts":[<バイト数>, …],"versions":[{"revision":…,"files":{<名前>:<texts の番号>}}]}\n
 *     <1 つ目の中身の先頭><2 つ目の中身の先頭>…<1 つ目の続き>…
 *
 * 組はそれだけで読める。別の組や別の版の中身には頼らない。壊れていれば (gzip の検査で落ちる・長さが
 * 合わない) null を返し、一部だけを返すことはしない。
 */

import { parseSketchFiles, type SketchFiles } from "@p5stage/shared";

/** 組に入れる版 1 つ。 */
export interface PackedVersion {
  readonly revision: string;
  readonly files: SketchFiles;
}

/** 交互に並べる 1 切れの大きさ。32 KB の窓に、4 版ほどの同じ位置が入る。 */
const STRIPE_BYTES = 8 * 1024;

const NEWLINE = 0x0a;

interface PackHeader {
  readonly v: 1;
  /** 中身ごとのバイト数 (UTF-8)。 */
  readonly texts: readonly number[];
  readonly versions: readonly {
    readonly revision: string;
    /** ファイル名 → `texts` の番号。 */
    readonly files: Readonly<Record<string, number>>;
  }[];
}

/** 中身を並べる順 (何番目の中身の、どこからどこまで)。書くときも読むときもこの順でたどる。 */
function* stripes(
  lengths: readonly number[]
): Generator<{ readonly index: number; readonly from: number; to: number }> {
  const longest = lengths.reduce((max, length) => Math.max(max, length), 0);
  for (let from = 0; from < longest; from += STRIPE_BYTES) {
    for (const [index, length] of lengths.entries()) {
      if (from < length) {
        yield { index, from, to: Math.min(from + STRIPE_BYTES, length) };
      }
    }
  }
}

async function through(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream
): Promise<Uint8Array> {
  const piped = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

/** 版を 1 つの組にまとめる。 */
export async function encodePack(
  versions: readonly PackedVersion[]
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const known = new Map<string, number>();
  const texts: Uint8Array[] = [];
  const header: PackHeader = {
    v: 1,
    versions: versions.map(({ revision, files }) => ({
      revision,
      files: Object.fromEntries(
        Object.entries(files).map(([name, content]) => {
          let index = known.get(content);
          if (index === undefined) {
            index = texts.length;
            known.set(content, index);
            texts.push(encoder.encode(content));
          }
          return [name, index];
        })
      ),
    })),
    texts: texts.map((text) => text.length),
  };

  const head = encoder.encode(`${JSON.stringify(header)}\n`);
  const plain = new Uint8Array(
    header.texts.reduce((total, length) => total + length, head.length)
  );
  plain.set(head);
  let at = head.length;
  for (const { index, from, to } of stripes(header.texts)) {
    plain.set((texts[index] as Uint8Array).subarray(from, to), at);
    at += to - from;
  }
  return through(plain, new CompressionStream("gzip"));
}

/** 組を開く。版の SHA → 中身。壊れていれば null。 */
export async function decodePack(
  bytes: Uint8Array
): Promise<ReadonlyMap<string, SketchFiles> | null> {
  try {
    const plain = await through(bytes, new DecompressionStream("gzip"));
    const split = plain.indexOf(NEWLINE);
    if (split === -1) return null;
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const header = JSON.parse(
      decoder.decode(plain.subarray(0, split))
    ) as PackHeader;
    if (header.v !== 1) return null;

    const buffers = header.texts.map((length) => new Uint8Array(length));
    let at = split + 1;
    for (const { index, from, to } of stripes(header.texts)) {
      const piece = plain.subarray(at, at + to - from);
      if (piece.length !== to - from) return null;
      (buffers[index] as Uint8Array).set(piece, from);
      at += piece.length;
    }
    if (at !== plain.length) return null;

    const texts = buffers.map((buffer) => decoder.decode(buffer));
    const opened = new Map<string, SketchFiles>();
    for (const { revision, files } of header.versions) {
      const parsed = parseSketchFiles(
        Object.fromEntries(
          Object.entries(files).map(([name, index]) => [name, texts[index]])
        )
      );
      if (parsed === null) return null;
      opened.set(revision, parsed);
    }
    return opened;
  } catch {
    return null;
  }
}
