/**
 * まとめて送る版の組 (#913 / ADR 0913)。エディタが組み、`POST /api/sketches/[id]/runs` が読む。
 *
 * 続けて実行した版は、変えていないファイルが並ぶ。同じ中身は `texts` に 1 回だけ載せ、版からは番号で
 * 指す。ここは Worker にもブラウザにも頼らない。
 */

import { fileByteLength, type SketchFiles } from "@p5stage/shared";

import { readSaveId } from "./save-receipts";

/** 1 組に入れる版の数の上限。 */
export const MAX_GROUP_RUNS = 32;

/**
 * 1 組の中身の合計の上限 (バイト。同じ中身は 1 回だけ数える)。1 版だけの組には当てない —
 * 1 版の大きさは、今までの保存と同じ決まり (`validateSketchFiles`) が見る。
 */
export const MAX_GROUP_BYTES = 4_000_000;

/** 実行した時刻として受け取る、いちばん古いもの。端末の列を持つ期限 (30 日) に合わせる。 */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** 組に入れる版 1 つ。 */
export interface GroupedRun {
  /** 保存の ID (#1228)。 */
  readonly id: string;
  readonly files: SketchFiles;
  /** 実行した時刻 (ミリ秒)。 */
  readonly ranAt: number;
}

/** 送る本文。 */
export interface RunGroupBody {
  readonly baseRevision: string;
  /** 作者の明示の保存を含むか (#1017)。 */
  readonly urgent: boolean;
  readonly texts: readonly string[];
  readonly runs: readonly {
    readonly id: string;
    /** 実行してから何ミリ秒たったか。端末の時計がずれていても、受け取った側の時刻に直せる。 */
    readonly ageMs: number;
    readonly files: Readonly<Record<string, number>>;
  }[];
}

/** 列の先頭から、1 組に入る版の数 (1 以上。空なら 0)。 */
export function groupSize(runs: readonly Pick<GroupedRun, "files">[]): number {
  const known = new Set<string>();
  let bytes = 0;
  for (const [index, { files }] of runs.entries()) {
    for (const content of Object.values(files)) {
      if (known.has(content)) continue;
      known.add(content);
      bytes += fileByteLength(content);
    }
    if (index > 0 && (index >= MAX_GROUP_RUNS || bytes > MAX_GROUP_BYTES)) {
      return index;
    }
  }
  return runs.length;
}

export function encodeRunGroup(
  baseRevision: string,
  runs: readonly GroupedRun[],
  urgent: boolean,
  now: number
): RunGroupBody {
  const texts: string[] = [];
  const known = new Map<string, number>();
  const indexOf = (content: string): number => {
    const found = known.get(content);
    if (found !== undefined) return found;
    known.set(content, texts.length);
    return texts.push(content) - 1;
  };
  return {
    baseRevision,
    urgent,
    runs: runs.map(({ id, files, ranAt }) => ({
      id,
      ageMs: Math.max(0, now - ranAt),
      files: Object.fromEntries(
        Object.entries(files).map(([name, content]) => [name, indexOf(content)])
      ),
    })),
    texts,
  };
}

/** `ageMs` を実行した時刻に直す。読めなければ null。 */
export function readRanAt(value: unknown, now: number): number | null {
  return typeof value === "number" && value >= 0 && value <= MAX_AGE_MS
    ? Math.round(now - value)
    : null;
}

/** 受け取った組の版 1 つ。`files` はまだ確かめていない。 */
export interface ReceivedRun {
  readonly saveId: string;
  readonly ranAt: number | null;
  readonly files: Readonly<Record<string, string>>;
}

export type DecodedGroup =
  | { readonly kind: "ok"; readonly runs: readonly ReceivedRun[] }
  /** 形が違う。 */
  | { readonly kind: "invalid" }
  /** 版が多すぎる・大きすぎる。 */
  | { readonly kind: "too_large" };

/** 本文の `runs` と `texts` を読む。中身がファイル構成として正しいかは、呼び出し側が確かめる。 */
export function decodeRunGroup(body: unknown, now: number): DecodedGroup {
  const { runs, texts } = (body ?? {}) as { runs?: unknown; texts?: unknown };
  if (!Array.isArray(runs) || runs.length === 0) return { kind: "invalid" };
  if (
    !Array.isArray(texts) ||
    !texts.every((text): text is string => typeof text === "string")
  ) {
    return { kind: "invalid" };
  }
  if (runs.length > MAX_GROUP_RUNS) return { kind: "too_large" };
  if (
    runs.length > 1 &&
    texts.reduce((total, text) => total + fileByteLength(text), 0) >
      MAX_GROUP_BYTES
  ) {
    return { kind: "too_large" };
  }

  const received: ReceivedRun[] = [];
  for (const run of runs as readonly unknown[]) {
    const { id, ageMs, files } = (run ?? {}) as Record<string, unknown>;
    const saveId = readSaveId({ saveId: id });
    if (saveId === null || typeof files !== "object" || files === null) {
      return { kind: "invalid" };
    }
    const entries: [string, string][] = [];
    for (const [name, index] of Object.entries(files)) {
      const text =
        typeof index === "number" && Object.hasOwn(texts, index)
          ? texts[index]
          : undefined;
      if (text === undefined) return { kind: "invalid" };
      entries.push([name, text]);
    }
    received.push({
      saveId,
      ranAt: readRanAt(ageMs, now),
      files: Object.fromEntries(entries),
    });
  }
  return { kind: "ok", runs: received };
}
