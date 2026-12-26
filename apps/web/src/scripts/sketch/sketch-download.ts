/**
 * 「ZIP でダウンロード」(#1170 / ADR 1170)。p5stage に保存済みの最新版のコードと素材を
 * ZIP 一つで手元に取り出す。
 *
 * 1. 事前確認 (`GET /api/sketches/:id/archive`) で、保存済みの最新版と、その版を固定した
 *    ダウンロードの URL を受け取る。作れないならここで理由を知らせて終える
 * 2. その URL を `a[download]` で開く。中身はページのメモリに溜めず、ブラウザが直接保存する
 *    (`a[download]` は離脱の確認からも外れる — `draft/leave-guard.ts`)
 *
 * ダウンロードは保存も Gist への同期も起こさない。未保存の変更は入らないので、あれば先に
 * 「最後に保存した版をダウンロードします」と知らせる。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { apiMessage, pageLocale } from "../ui/page-locale";

const t = savingMessages(pageLocale());

/** 事前確認の応答。 */
interface ArchiveReady {
  readonly revision: string;
  readonly fileName: string;
  readonly url: string;
}

export interface SketchDownloadOptions {
  /** 開いている作品の ID。保存したことが無ければ null。 */
  readonly sketchId: () => string | null;
  /** エディタにだけある (まだ送っていない) 変更があるか。 */
  readonly hasUnsavedChanges: () => boolean;
  /** 開いたときに中身を読めなかった (Gist にだけある) ファイルの名前 (#1020)。 */
  readonly omittedNames: () => readonly string[];
  /** 開いたときに、一覧に載りきらないファイルが Gist にあったか (#1192)。 */
  readonly fileListIncomplete: () => boolean;
  /** 利用者に知らせる。 */
  readonly notify: (message: string, type: "info" | "error") => void;
  /** 受け取った URL を保存させる。既定は `a[download]` を押す。 */
  readonly save?: (url: string, fileName: string) => void;
  readonly fetch?: typeof fetch;
}

export const UNSAVED_NOTICE = t.downloadUnsaved;

export const LIST_INCOMPLETE_NOTICE = t.downloadIncomplete;

/** ダウンロードの前に知らせること。 */
export function downloadNotices(state: {
  readonly unsaved: boolean;
  readonly omitted: readonly string[];
  readonly listIncomplete: boolean;
}): string[] {
  const notices: string[] = [];
  if (state.unsaved) notices.push(UNSAVED_NOTICE);
  if (state.omitted.length > 0) {
    notices.push(t.downloadOmitted(state.omitted.join(", ")));
  }
  if (state.listIncomplete) notices.push(LIST_INCOMPLETE_NOTICE);
  return notices;
}

function clickDownload(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function isArchiveReady(value: unknown): value is ArchiveReady {
  const body = value as Partial<ArchiveReady> | null;
  return (
    typeof body?.revision === "string" &&
    typeof body.fileName === "string" &&
    typeof body.url === "string" &&
    body.url.startsWith("/api/sketches/")
  );
}

/** 押されたときの一連。失敗は `notify` で知らせ、投げない。 */
export async function downloadSketchArchive(
  options: SketchDownloadOptions
): Promise<void> {
  const id = options.sketchId();
  if (id === null) {
    options.notify(t.downloadSavedOnly, "error");
    return;
  }

  const fetcher = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetcher(
      `/api/sketches/${encodeURIComponent(id)}/archive`,
      {
        headers: { Accept: "application/json" },
      }
    );
  } catch {
    options.notify(t.downloadOffline, "error");
    return;
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isArchiveReady(body)) {
    options.notify(apiMessage(body) ?? t.downloadFailed, "error");
    return;
  }

  for (const notice of downloadNotices({
    unsaved: options.hasUnsavedChanges(),
    omitted: options.omittedNames(),
    listIncomplete: options.fileListIncomplete(),
  })) {
    options.notify(notice, "info");
  }
  (options.save ?? clickDownload)(body.url, body.fileName);
}
