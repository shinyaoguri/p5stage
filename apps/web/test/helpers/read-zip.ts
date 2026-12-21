/**
 * テスト用の小さな ZIP の読み手 (#1170)。本番の書き手 (`lib/archive/zip.ts`) とは別に、
 * 書式 (APPNOTE) どおりに中央ディレクトリから読み、CRC と大きさを照合する。
 *
 * 照合に失敗したら投げる。読めた項目は名前・中身・時刻を返す。
 */

import { crc32, inflateRawSync } from "node:zlib";

export interface ReadZipEntry {
  readonly name: string;
  readonly method: number;
  readonly data: Uint8Array;
  /** 拡張タイムスタンプ (0x5455) の更新時刻 (秒)。無ければ null。 */
  readonly unixTime: number | null;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function unixTimeFrom(extra: Uint8Array): number | null {
  const v = view(extra);
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = v.getUint16(at, true);
    const size = v.getUint16(at + 2, true);
    if (id === 0x5455 && size >= 5 && (extra[at + 4]! & 1) === 1) {
      return v.getUint32(at + 5, true);
    }
    at += 4 + size;
  }
  return null;
}

export function readZip(bytes: Uint8Array): ReadZipEntry[] {
  const v = view(bytes);
  const eocd = bytes.length - 22;
  if (eocd < 0 || v.getUint32(eocd, true) !== 0x06054b50) {
    throw new Error("終端の記録 (EOCD) がありません");
  }
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOffset = v.getUint32(eocd + 16, true);
  if (cdOffset + cdSize !== eocd) {
    throw new Error("中央ディレクトリの位置と大きさが終端と合いません");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ReadZipEntry[] = [];
  let at = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (v.getUint32(at, true) !== 0x02014b50) {
      throw new Error(`中央ディレクトリの ${i} 番目の署名が違います`);
    }
    const flags = v.getUint16(at + 8, true);
    const method = v.getUint16(at + 10, true);
    const crc = v.getUint32(at + 16, true);
    const compressedSize = v.getUint32(at + 20, true);
    const size = v.getUint32(at + 24, true);
    const nameLength = v.getUint16(at + 28, true);
    const extraLength = v.getUint16(at + 30, true);
    const commentLength = v.getUint16(at + 32, true);
    const localOffset = v.getUint32(at + 42, true);
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    const name = decoder.decode(nameBytes);
    const extra = bytes.subarray(
      at + 46 + nameLength,
      at + 46 + nameLength + extraLength
    );
    if ((flags & 0x0800) === 0)
      throw new Error(`${name}: UTF-8 の印がありません`);

    // 各項目の頭 (ローカルヘッダ) と、名前が中央ディレクトリと一致するか。
    if (v.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`${name}: ローカルヘッダの署名が違います`);
    }
    const localNameLength = v.getUint16(localOffset + 26, true);
    const localExtraLength = v.getUint16(localOffset + 28, true);
    const localName = decoder.decode(
      bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength)
    );
    if (localName !== name) throw new Error(`${name}: 名前が食い違います`);

    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    const data =
      method === 0
        ? new Uint8Array(raw)
        : method === 8
          ? new Uint8Array(inflateRawSync(raw))
          : null;
    if (data === null) throw new Error(`${name}: 知らない圧縮方式 ${method}`);
    if (data.length !== size)
      throw new Error(`${name}: 展開後の大きさが違います`);
    if (crc32(data) !== crc) throw new Error(`${name}: CRC が合いません`);

    // データ記述子 (flag bit 3) が中央ディレクトリと同じ値を持つか。
    if ((flags & 0x0008) !== 0) {
      const d = dataStart + compressedSize;
      if (
        v.getUint32(d, true) !== 0x08074b50 ||
        v.getUint32(d + 4, true) !== crc ||
        v.getUint32(d + 8, true) !== compressedSize ||
        v.getUint32(d + 12, true) !== size
      ) {
        throw new Error(`${name}: データ記述子が中央ディレクトリと合いません`);
      }
    }

    entries.push({ name, method, data, unixTime: unixTimeFrom(extra) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** ストリームを最後まで読んで 1 つのバイト列にする。 */
export async function collect(
  stream: ReadableStream<Uint8Array>
): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
