/**
 * 作品の 2 つの版のコードの差分を行単位で組む (#275 / ADR 0057)。
 *
 * サーバで組んで HTML で出すための純関数。D1 にも R2 にも DOM にも触らない。
 * 行の差分そのものは jsdiff (`diff`、Myers の差分) の `structuredPatch` に任せ、
 * ここではファイルの突き合わせ・並べ方・上限・行番号の振り方を受け持つ。
 *
 * 主催の進み具合の画面のために作ったが、作品やスタジオの型には触らない。
 * 作品ページに載せるかは別に決める (ADR 0057)。
 */

import type { SketchFiles } from "@p5stage/shared";
import { structuredPatch } from "diff";

import { orderedFileNames } from "./content";

/** 変わった行の前後に添える行数。 */
export const DIFF_CONTEXT_LINES = 3;

/** 差分を組む上限。超えたものは組まずに、その旨だけを出す。 */
export interface DiffLimits {
  /** 1 ファイルの片側の行数。 */
  readonly maxLines: number;
  /** 1 ファイルの片側の大きさ (UTF-8 のバイト数)。 */
  readonly maxBytes: number;
  /** 1 回の差分で中身まで組むファイルの数。超えた分は名前だけを並べる。 */
  readonly maxFiles: number;
}

export const DEFAULT_DIFF_LIMITS: DiffLimits = {
  maxLines: 5_000,
  maxBytes: 200 * 1024,
  maxFiles: 50,
};

/** ファイルの変わり方。変わらないファイルは並べない。 */
export type FileChange = "added" | "removed" | "modified";

export interface DiffLine {
  readonly kind: "context" | "added" | "removed";
  /** 行の中身 (改行を除く。CRLF の `\r` も除く)。 */
  readonly text: string;
  /** 前の版での行番号。足した行は null。 */
  readonly oldNumber: number | null;
  /** 後の版での行番号。消した行は null。 */
  readonly newNumber: number | null;
  /** この行がファイルの最後で、後ろに改行が無い。 */
  readonly noNewlineAtEnd: boolean;
}

export interface DiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly DiffLine[];
}

export type FileDiff =
  | {
      readonly name: string;
      readonly change: FileChange;
      readonly kind: "lines";
      readonly hunks: readonly DiffHunk[];
      /** 足した行の数。 */
      readonly added: number;
      /** 消した行の数。 */
      readonly removed: number;
    }
  | {
      readonly name: string;
      readonly change: FileChange;
      /** 片側が上限を超えたので、差分を組まなかった。 */
      readonly kind: "too-large";
    }
  | {
      readonly name: string;
      readonly change: FileChange;
      /** 組むファイルの数の上限を超えたので、名前だけを並べる。 */
      readonly kind: "omitted";
    };

const encoder = new TextEncoder();

/** 片側が上限を超えるか。空のファイル (消した・足した側) は 0 行。 */
function exceeds(content: string, limits: DiffLimits): boolean {
  if (content.length > limits.maxBytes) {
    // UTF-16 の長さがすでに超えていれば、UTF-8 でも超えている。
    return true;
  }
  if (encoder.encode(content).length > limits.maxBytes) return true;
  let lines = 1;
  for (let index = content.indexOf("\n"); index !== -1;) {
    lines += 1;
    if (lines > limits.maxLines) return true;
    index = content.indexOf("\n", index + 1);
  }
  return false;
}

/** jsdiff の hunk を、行番号を振った行の列にする。 */
function toHunk(hunk: {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}): DiffHunk {
  const lines: DiffLine[] = [];
  let oldNumber = hunk.oldStart;
  let newNumber = hunk.newStart;
  for (const raw of hunk.lines) {
    const marker = raw.charAt(0);
    if (marker === "\\") {
      // 「\ No newline at end of file」は直前の行に付けるフラグにする。
      const previous = lines.pop();
      if (previous !== undefined) {
        lines.push({ ...previous, noNewlineAtEnd: true });
      }
      continue;
    }
    const text = raw.slice(1).replace(/\r$/, "");
    if (marker === "+") {
      lines.push({
        kind: "added",
        text,
        oldNumber: null,
        newNumber,
        noNewlineAtEnd: false,
      });
      newNumber += 1;
    } else if (marker === "-") {
      lines.push({
        kind: "removed",
        text,
        oldNumber,
        newNumber: null,
        noNewlineAtEnd: false,
      });
      oldNumber += 1;
    } else {
      lines.push({
        kind: "context",
        text,
        oldNumber,
        newNumber,
        noNewlineAtEnd: false,
      });
      oldNumber += 1;
      newNumber += 1;
    }
  }
  return {
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines,
  };
}

/**
 * 2 つの版のファイルを突き合わせ、変わったファイルごとの差分を返す。
 *
 * - 並べ方は作品ページと同じ (`orderedFileNames`: 既定の 3 ファイルが先、残りは名前順)
 * - 足したファイルは空からの差分、消したファイルは空への差分として組む
 * - 中身が同じファイルは並べない
 * - 片側が上限 (行数・大きさ) を超えるファイルは `too-large`。組むファイルの数の上限を
 *   超えた分は `omitted` (どちらも名前と変わり方だけは並べる)
 */
export function diffSketchFiles(
  before: SketchFiles,
  after: SketchFiles,
  limits: DiffLimits = DEFAULT_DIFF_LIMITS
): FileDiff[] {
  const names = orderedFileNames({ ...before, ...after });
  const result: FileDiff[] = [];
  let built = 0;
  for (const name of names) {
    const oldContent = before[name];
    const newContent = after[name];
    if (oldContent === newContent) continue;
    const change: FileChange =
      oldContent === undefined
        ? "added"
        : newContent === undefined
          ? "removed"
          : "modified";
    const oldText = oldContent ?? "";
    const newText = newContent ?? "";
    if (built >= limits.maxFiles) {
      result.push({ name, change, kind: "omitted" });
      continue;
    }
    built += 1;
    if (exceeds(oldText, limits) || exceeds(newText, limits)) {
      result.push({ name, change, kind: "too-large" });
      continue;
    }
    const patch = structuredPatch(name, name, oldText, newText, "", "", {
      context: DIFF_CONTEXT_LINES,
    });
    const hunks = patch.hunks.map(toHunk);
    let added = 0;
    let removed = 0;
    for (const hunk of hunks) {
      for (const line of hunk.lines) {
        if (line.kind === "added") added += 1;
        else if (line.kind === "removed") removed += 1;
      }
    }
    result.push({ name, change, kind: "lines", hunks, added, removed });
  }
  return result;
}
