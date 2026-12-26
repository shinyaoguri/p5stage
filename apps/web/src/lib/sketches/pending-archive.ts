/**
 * Gist に届いていない版を、途中の版も含めて ZIP で取り出す (#1226 / ADR 0153・1170 の追記)。
 *
 * 同期が止まって画面でも再開できないとき (版が多すぎる・コピーが壊れている・Gist が消えた) に、
 * 作者が p5stage にしか無い版を手元へ移せるようにする。**読むだけ**で、控えも同期も変えない。
 *
 * ```
 * <作品名>-未同期の版/
 *   0001_20261223T010203Z_<版の ID の先頭 7 桁>/index.html …
 *   0002_…/
 *   versions.tsv
 *   README.txt
 * ```
 *
 * - 版のフォルダの中身は R2 のコピーのまま。素材 (画像・音声) は入れない — 版の数だけ大きくなる。
 *   最新版の素材は今までの ZIP (`archive.ts`) が持つ
 * - 読めない版は飛ばして続け、`versions.tsv` に理由を残す。一覧は読み終えてから書く
 * - 履歴を取り込み直す形式ではない (#908 の 2026-12-20 の決定のうち、ここは変えない)
 */

import type { SketchFiles } from "@p5stage/shared";

import type { ZipEntry } from "../archive/zip";

import { archiveFolderName } from "../archive/folder-name";
import type { Locale } from "../i18n/locale";
import type { UnsyncedRevision } from "./gist-outbox";
import { RevisionReader, type RevisionSource } from "./revision-store";
import type { Sketch } from "./sketch";

/**
 * 1 つの ZIP に入れる版の数。1 版のファイルは 300 まで (`MAX_FILE_COUNT`) なので、ZIP の項目の数の
 * 上限 (65,535) に必ず収まる。
 */
export const PENDING_ARCHIVE_REVISIONS = 200;

/** 分けた ZIP の 1 つ。`from`・`to` は 1 から数えた版の番号 (両端を含む)。 */
export interface PendingPart {
  readonly part: number;
  readonly from: number;
  readonly to: number;
}

interface ArchiveText {
  /** フォルダ名の末尾。 */
  readonly folder: string;
  /** `versions.tsv` の見出しと、版を読めなかった理由。 */
  readonly columns: readonly string[];
  readonly missing: string;
  readonly failed: string;
  readonly readme: (
    total: number,
    part: PendingPart,
    count: number,
    unreadable: number
  ) => readonly string[];
}

const TEXT: Readonly<Record<Locale, ArchiveText>> = {
  en: {
    folder: "unsynced",
    columns: ["number", "time (UTC)", "revision", "folder", "state"],
    missing: "unreadable (the copy is missing or broken)",
    failed: "unreadable (temporary failure; downloading again may work)",
    readme: (total, part, count, unreadable) => [
      "Revisions saved on p5stage that aren't in the Gist yet.",
      "",
      `- This ZIP has revisions ${part.from} to ${part.to} of ${total}`,
      "- Folders are in the order saved, named number_time (UTC)_start of the revision ID",
      "- versions.tsv lists each number, time, revision ID, and whether it could be read",
      unreadable === 0
        ? "- Every revision could be read"
        : `- ${unreadable} of ${count} revisions couldn't be read and have no folder. See versions.tsv`,
      '- Images, sounds, and other assets aren\'t included. Get the latest ones with "Download ZIP" in the editor',
      "",
    ],
  },
  ja: {
    folder: "未同期の版",
    columns: ["番号", "時刻 (UTC)", "版の ID", "フォルダ", "状態"],
    missing: "読めない (コピーが無いか壊れている)",
    failed: "読めない (一時的な失敗。取り出し直すと読めることがある)",
    readme: (total, part, count, unreadable) => [
      "p5stage で保存し、まだ Gist に届いていない版です。",
      "",
      `- 全部で ${total} 版あり、この ZIP は ${part.from} 番から ${part.to} 番までです`,
      "- フォルダは保存した順です。名前は「番号_時刻 (UTC)_版の ID の先頭」です",
      "- versions.tsv に、番号・時刻・版の ID・読めたかどうかの一覧があります",
      unreadable === 0
        ? "- 読めなかった版はありません"
        : `- ${count} 版のうち ${unreadable} 版は読めなかったため、フォルダがありません。どの版かは versions.tsv で分かります`,
      "- 画像や音声などの素材は入っていません。最新版の素材は、エディタの「情報」の「ZIP でダウンロード」に入ります",
      "",
    ],
  },
};

/** 版の数から、ZIP の分け方を決める。0 版なら空。 */
export function pendingParts(total: number): PendingPart[] {
  return Array.from(
    { length: Math.ceil(total / PENDING_ARCHIVE_REVISIONS) },
    (_, index) => ({
      part: index + 1,
      from: index * PENDING_ARCHIVE_REVISIONS + 1,
      to: Math.min((index + 1) * PENDING_ARCHIVE_REVISIONS, total),
    })
  );
}

/** ZIP のフォルダ名 (拡張子の前の名前)。分けたときは、展開して混ざらないよう番号の範囲を付ける。 */
export function pendingFolderName(
  sketch: Pick<Sketch, "id" | "title">,
  part: PendingPart,
  total: number,
  locale: Locale = "ja"
): string {
  const range =
    total > PENDING_ARCHIVE_REVISIONS ? ` ${part.from}-${part.to}` : "";
  return `${archiveFolderName(sketch.title, sketch.id)}-${TEXT[locale].folder}${range}`;
}

/** `20261223T010203Z`。フォルダ名に使える形で、名前の順が時刻の順になる。 */
function compactTime(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]|\.\d+/g, "");
}

export interface PendingArchiveInput {
  readonly source: RevisionSource;
  readonly gistId: string;
  /** 控えの版の全部 (`listUnsyncedRevisions` の順)。番号はこの並びで付ける。 */
  readonly revisions: readonly UnsyncedRevision[];
  readonly part: PendingPart;
  readonly folder: string;
  /** 中に入れる説明の言語。 */
  readonly locale?: Locale;
}

/** ZIP の項目を、版を 1 つずつ読みながら順に出す。 */
export async function* pendingArchiveEntries(
  input: PendingArchiveInput
): AsyncGenerator<ZipEntry, void, undefined> {
  const { source, gistId, revisions, part, folder, locale = "ja" } = input;
  const text = TEXT[locale];
  const encoder = new TextEncoder();
  const reader = new RevisionReader(source, gistId);
  const lines = [text.columns.join("\t")];
  let unreadable = 0;

  const slice = revisions.slice(part.from - 1, part.to);
  for (const [index, { revision, committedAt }] of slice.entries()) {
    const number = part.from + index;
    let files: SketchFiles | null = null;
    let state: string = text.missing;
    try {
      files = await reader.read(revision);
    } catch (error) {
      console.error("未同期の版を読めませんでした", gistId, revision, error);
      state = text.failed;
    }
    let directory = "";
    if (files === null) {
      unreadable += 1;
    } else {
      state = "ok";
      directory = `${String(number).padStart(4, "0")}_${compactTime(committedAt)}_${revision.slice(0, 7)}`;
      for (const name of Object.keys(files).sort()) {
        yield {
          name: `${folder}/${directory}/${name}`,
          kind: "deflate",
          data: encoder.encode(files[name]!),
          modifiedAt: committedAt,
        };
      }
    }
    lines.push(
      [
        number,
        new Date(committedAt).toISOString(),
        revision,
        directory,
        state,
      ].join("\t")
    );
  }

  yield {
    name: `${folder}/versions.tsv`,
    kind: "deflate",
    data: encoder.encode(`${lines.join("\n")}\n`),
  };
  yield {
    name: `${folder}/README.txt`,
    kind: "deflate",
    data: encoder.encode(
      text.readme(revisions.length, part, slice.length, unreadable).join("\n")
    ),
  };
}
