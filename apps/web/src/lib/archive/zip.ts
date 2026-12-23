/**
 * ZIP を流しながら作る (#1170 / ADR 1170)。作品の退避用の ZIP に使う。
 *
 * 素材は 1 人 250MB まで持てるので、Worker のメモリに全体を溜めず、項目ごとに頭・中身・
 * データ記述子を順に流し、最後に中央ディレクトリを書く。CRC と大きさは中身を流し終えるまで
 * 分からないので、すべての項目でデータ記述子 (汎用フラグの bit 3) を使う。
 *
 * - テキスト (`deflate`): `CompressionStream("deflate-raw")` で縮める。作品のファイルは
 *   1MB までなので、まとめて縮めてよい
 * - 素材 (`store`): 画像・音声は既に圧縮されているので縮めない。流しながら CRC を数える
 * - 名前は UTF-8 (bit 11)。時刻は DOS 時刻 (UTC) に加え、展開する道具が時差を正しく扱える
 *   拡張タイムスタンプ (0x5455) を付ける
 * - ZIP64 は使わない。全体が 4GB を超える組み合わせは呼ぶ側が `estimateZipBytes` で断る
 *
 * - 項目は `AsyncIterable` でも受ける。版をいくつも入れる ZIP (#1226) が、中身を 1 つずつ読みながら
 *   流すため。項目ごとの時刻 (`modifiedAt`) も持てる
 *
 * 書式: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 */

interface EntryBase {
  readonly name: string;
  /** この項目の時刻 (エポックミリ秒)。省けば `zipStream` に渡した時刻。 */
  readonly modifiedAt?: number;
}

/** テキストの項目。中身はまとめて縮める。 */
export interface DeflateEntry extends EntryBase {
  readonly kind: "deflate";
  readonly data: Uint8Array;
}

/** 縮めずに流す項目 (素材)。`size` は宣言した大きさで、流れてきた量と違えば失敗にする。 */
export interface StoreEntry extends EntryBase {
  readonly kind: "store";
  readonly size: number;
  readonly open: () => Promise<ReadableStream<Uint8Array>>;
}

export type ZipEntry = DeflateEntry | StoreEntry;

/** ZIP64 を使わずに表せる大きさ・位置の上限。 */
export const MAX_ZIP_BYTES = 0xffffffff;

/** 項目の数の上限 (終端の記録の 16 ビット)。 */
export const MAX_ENTRIES = 0xffff;

const LOCAL_HEADER = 30;
const DATA_DESCRIPTOR = 16;
const CENTRAL_HEADER = 46;
const END_OF_CENTRAL_DIRECTORY = 22;
/** 拡張タイムスタンプの追加領域 (頭 4 + 印 1 + 時刻 4)。 */
const TIME_EXTRA = 9;

/** データ記述子を使う (bit 3) + 名前は UTF-8 (bit 11)。 */
const FLAGS = 0x0008 | 0x0800;
/** 展開に要る版 (2.0: deflate・フォルダ)。 */
const VERSION = 20;

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 を続きから数える。最初は `crc` を 0 で呼ぶ。 */
function crc32(crc: number, bytes: Uint8Array): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return ~c >>> 0;
}

/**
 * 全体の大きさの上限の見積もり。テキストは縮めても deflate の枠の分だけ増えうるので、
 * 少し余分に数える。呼ぶ側はこれが `MAX_ZIP_BYTES` を超えたら作らずに断る。
 */
export function estimateZipBytes(entries: readonly ZipEntry[]): number {
  let total = END_OF_CENTRAL_DIRECTORY;
  for (const entry of entries) {
    const name = encoder.encode(entry.name).length;
    const body =
      entry.kind === "store"
        ? entry.size
        : entry.data.length + Math.ceil(entry.data.length / 16_000) * 5 + 16;
    total +=
      LOCAL_HEADER +
      CENTRAL_HEADER +
      2 * (name + TIME_EXTRA) +
      body +
      DATA_DESCRIPTOR;
  }
  return total;
}

/** DOS 形式の時刻と日付 (UTC)。1980 年より前は 1980-01-01 にする。 */
function dosDateTime(ms: number): { time: number; date: number } {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  if (year < 1980) return { time: 0, date: (1 << 5) | 1 };
  return {
    time:
      (d.getUTCHours() << 11) |
      (d.getUTCMinutes() << 5) |
      Math.floor(d.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

function timeExtra(unixSeconds: number): Uint8Array {
  const bytes = new Uint8Array(TIME_EXTRA);
  const v = new DataView(bytes.buffer);
  v.setUint16(0, 0x5455, true);
  v.setUint16(2, 5, true);
  v.setUint8(4, 1); // 更新時刻だけを持つ
  v.setUint32(5, unixSeconds, true);
  return bytes;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 中央ディレクトリに書くために覚えておく、書き終えた項目。 */
interface Written {
  readonly name: Uint8Array;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
  readonly stamp: Stamp;
}

/** 名前の重なりと項目の数を、1 つずつ渡しながら確かめる。破れば投げる。 */
function entryGuard(): (name: string) => void {
  const seen = new Set<string>();
  return (name) => {
    if (seen.has(name)) {
      throw new Error(`同じ名前の項目を 2 度は置けません: ${name}`);
    }
    seen.add(name);
    if (seen.size > MAX_ENTRIES) {
      throw new Error(`ZIP に入れる項目が多すぎます (${MAX_ENTRIES} まで)`);
    }
  };
}

/**
 * 項目を順に ZIP にして流す。`modifiedAt` (エポックミリ秒) は、時刻を持たない項目の時刻にする。
 *
 * 名前の重なり・項目の数は、配列なら呼んだ時点で確かめて投げる。`AsyncIterable` では流しながら
 * 確かめる。中身の読み出しの失敗や、宣言と違う大きさは、ストリームの失敗として伝わる (既に送った
 * 分は取り消せないので、受け手には壊れたダウンロードとして見える)。
 */
export function zipStream(
  entries: readonly ZipEntry[] | AsyncIterable<ZipEntry>,
  modifiedAt: number
): ReadableStream<Uint8Array> {
  if (!(Symbol.asyncIterator in entries)) {
    const check = entryGuard();
    for (const entry of entries) check(entry.name);
  }
  const chunks = generate(entries, modifiedAt);

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}

interface Stamp {
  readonly time: number;
  readonly date: number;
  readonly extra: Uint8Array;
}

function stampOf(modifiedAt: number): Stamp {
  return {
    ...dosDateTime(modifiedAt),
    extra: timeExtra(Math.floor(modifiedAt / 1000)),
  };
}

async function* generate(
  entries: readonly ZipEntry[] | AsyncIterable<ZipEntry>,
  modifiedAt: number
): AsyncGenerator<Uint8Array, void, undefined> {
  const written: Written[] = [];
  let offset = 0;

  const advance = (bytes: number): void => {
    offset += bytes;
    if (offset > MAX_ZIP_BYTES) {
      throw new Error("ZIP が 4GB を超えるため作れません");
    }
  };

  const check = entryGuard();
  for await (const entry of entries) {
    check(entry.name);
    const stamp = stampOf(entry.modifiedAt ?? modifiedAt);
    const name = encoder.encode(entry.name);
    const method = entry.kind === "deflate" ? 8 : 0;
    const start = offset;

    const header = localHeader(name, method, stamp);
    advance(header.length);
    yield header;

    let crc = 0;
    let size = 0;
    let compressedSize: number;
    if (entry.kind === "deflate") {
      crc = crc32(0, entry.data);
      size = entry.data.length;
      const body = await deflateRaw(entry.data);
      compressedSize = body.length;
      advance(body.length);
      yield body;
    } else {
      const reader = (await entry.open()).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.length === 0) continue;
          crc = crc32(crc, value);
          size += value.length;
          if (size > entry.size) {
            // 宣言より多い。残りは読まずに止める (下で失敗にする)。
            await reader.cancel();
            break;
          }
          advance(value.length);
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
      if (size !== entry.size) {
        throw new Error(
          `${entry.name}: 宣言した大きさ (${entry.size}) と中身の大きさ (${size}) が違います`
        );
      }
      compressedSize = size;
    }

    const descriptor = dataDescriptor(crc, compressedSize, size);
    advance(descriptor.length);
    yield descriptor;
    written.push({
      name,
      method,
      crc,
      compressedSize,
      size,
      offset: start,
      stamp,
    });
  }

  const directoryStart = offset;
  for (const entry of written) {
    const record = centralHeader(entry);
    advance(record.length);
    yield record;
  }
  yield endOfCentralDirectory(
    written.length,
    offset - directoryStart,
    directoryStart
  );
}

function localHeader(
  name: Uint8Array,
  method: number,
  stamp: Stamp
): Uint8Array {
  const bytes = new Uint8Array(LOCAL_HEADER + name.length + stamp.extra.length);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, VERSION, true);
  v.setUint16(6, FLAGS, true);
  v.setUint16(8, method, true);
  v.setUint16(10, stamp.time, true);
  v.setUint16(12, stamp.date, true);
  // CRC・大きさ (14〜25) はデータ記述子に書くので 0 のまま。
  v.setUint16(26, name.length, true);
  v.setUint16(28, stamp.extra.length, true);
  bytes.set(name, LOCAL_HEADER);
  bytes.set(stamp.extra, LOCAL_HEADER + name.length);
  return bytes;
}

function dataDescriptor(
  crc: number,
  compressedSize: number,
  size: number
): Uint8Array {
  const bytes = new Uint8Array(DATA_DESCRIPTOR);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x08074b50, true);
  v.setUint32(4, crc, true);
  v.setUint32(8, compressedSize, true);
  v.setUint32(12, size, true);
  return bytes;
}

function centralHeader(entry: Written): Uint8Array {
  const { stamp } = entry;
  const bytes = new Uint8Array(
    CENTRAL_HEADER + entry.name.length + stamp.extra.length
  );
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x02014b50, true);
  v.setUint16(4, VERSION, true);
  v.setUint16(6, VERSION, true);
  v.setUint16(8, FLAGS, true);
  v.setUint16(10, entry.method, true);
  v.setUint16(12, stamp.time, true);
  v.setUint16(14, stamp.date, true);
  v.setUint32(16, entry.crc, true);
  v.setUint32(20, entry.compressedSize, true);
  v.setUint32(24, entry.size, true);
  v.setUint16(28, entry.name.length, true);
  v.setUint16(30, stamp.extra.length, true);
  // 注記・ディスク番号・属性 (32〜41) は 0。
  v.setUint32(42, entry.offset, true);
  bytes.set(entry.name, CENTRAL_HEADER);
  bytes.set(stamp.extra, CENTRAL_HEADER + entry.name.length);
  return bytes;
}

function endOfCentralDirectory(
  count: number,
  size: number,
  offset: number
): Uint8Array {
  const bytes = new Uint8Array(END_OF_CENTRAL_DIRECTORY);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, count, true);
  v.setUint16(10, count, true);
  v.setUint32(12, size, true);
  v.setUint32(16, offset, true);
  return bytes;
}
