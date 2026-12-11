/**
 * ファイル操作 (追加・削除・リネーム) の可否判定。
 *
 * タブ UI から切り離して純関数にしてある。判定の理由を日本語のメッセージで返し、
 * 呼び出し側はそれを表示するだけにする。ファイル名そのものの妥当性は
 * `@p5stage/shared` の `fileNameError` が正本で、ここは「いまのファイル構成の中で
 * その操作ができるか」だけを見る。
 */

import {
  ASSET_MANIFEST_FILE,
  ENTRY_FILE,
  LICENSE_FILE,
  MAX_USER_FILE_COUNT,
  TITLE_FILE_PREFIX,
  fileNameError,
  isReservedFileName,
} from "@p5stage/shared";

import { type ImeKeyEvent, isImeComposing } from "./ime";

/** 新規ファイル名の初期値。拡張子まで入れておくと言語が決まって編集を始めやすい。 */
const NEW_FILE_BASE = "untitled";
const NEW_FILE_EXTENSION = ".js";

/**
 * 削除もリネームもできないファイルか。
 *
 * `index.html` はランナーが読む実行の起点 (packages/shared の files.ts) で、
 * 失われるとスケッチが実行できなくなる。エディタからは消せないようにする。
 */
export function isProtectedFile(name: string): boolean {
  return name === ENTRY_FILE;
}

/**
 * p5stage が管理するファイルか (Phase 3-2)。
 *
 * `assets.json` はアセットの一覧 (ADR 0003)。**予約名**として扱い、手で作る名前にも
 * 変更後の名前にもさせない。中身の編集と削除は許す — 壊れたものを直せる必要があるし、
 * 削除は「アセットを全部外す」という筋の通った意思表示になる。
 */
export function isManagedFile(name: string): boolean {
  return name === ASSET_MANIFEST_FILE;
}

/**
 * 予約名を使おうとしたときの理由。使ってよいなら null。
 *
 * `LICENSE` は p5stage が作品のライセンスを書く名前 (#289 / ADR 0044)、`!` で始まる
 * 名前は Gist の見出しに作品名を出すファイルの名前 (#303 / ADR 0046)。
 */
function reservedNameError(name: string): string | null {
  if (name === LICENSE_FILE) {
    return `${LICENSE_FILE} は作品のライセンスを書く名前なので使えません。名前を変えてください`;
  }
  if (isReservedFileName(name)) {
    return `${TITLE_FILE_PREFIX} で始まる名前は Gist に作品名を書くファイルに使うので使えません。名前を変えてください`;
  }
  if (!isManagedFile(name)) return null;
  return `${ASSET_MANIFEST_FILE} はアセットの一覧に使う名前です`;
}

/** ファイルを追加できるか。できなければ理由を返す。 */
export function checkAddFile(
  name: string,
  existing: readonly string[]
): string | null {
  const error = fileNameError(name);
  if (error !== null) return error;
  if (existing.includes(name)) return `${name} は既にあります`;
  const reserved = reservedNameError(name);
  if (reserved !== null) return reserved;
  // `LICENSE` の 1 ファイル分は p5stage が使うので、利用者の上限は Gist の上限より 1 つ少ない。
  if (existing.length >= MAX_USER_FILE_COUNT) {
    return `ファイル数の上限 (${MAX_USER_FILE_COUNT}) です`;
  }
  return null;
}

/** ファイルの名前を変えられるか。できなければ理由を返す。 */
export function checkRenameFile(
  from: string,
  to: string,
  existing: readonly string[]
): string | null {
  if (!existing.includes(from)) return `${from} がありません`;
  if (isProtectedFile(from)) {
    return `${ENTRY_FILE} は実行の起点なので名前を変えられません`;
  }
  // 名前が変わらないのは操作の取り消しと同じで、失敗として扱う理由が無い。
  if (to === from) return null;
  // 改名を許すと、**何のエラーも出ないままアセットだけが消える** (一覧を見に行く
  // 名前が変わるだけなので、保存も実行も成功してしまう)。
  if (isManagedFile(from)) {
    return `${ASSET_MANIFEST_FILE} は名前を変えられません`;
  }
  const error = fileNameError(to);
  if (error !== null) return error;
  if (existing.includes(to)) return `${to} は既にあります`;
  const reserved = reservedNameError(to);
  if (reserved !== null) return reserved;
  return null;
}

/** ファイルを削除できるか。できなければ理由を返す。 */
export function checkRemoveFile(
  name: string,
  existing: readonly string[]
): string | null {
  if (!existing.includes(name)) return `${name} がありません`;
  if (isProtectedFile(name)) {
    return `${ENTRY_FILE} は実行の起点なので削除できません`;
  }
  return null;
}

/**
 * 削除した後に開くファイル。削除するとファイルが無くなるなら null。
 *
 * 消したタブと同じ位置 (右隣) を開く。末尾を消したときだけ左隣に寄る。
 */
export function nextActiveFile(
  existing: readonly string[],
  removed: string
): string | null {
  const index = existing.indexOf(removed);
  if (index < 0) return null;
  const rest = existing.filter((name) => name !== removed);
  if (rest.length === 0) return null;
  return rest[Math.min(index, rest.length - 1)] ?? null;
}

/** 追加するファイルの名前の初期値。既存と重ならないものを返す。 */
export function suggestFileName(existing: readonly string[]): string {
  const first = `${NEW_FILE_BASE}${NEW_FILE_EXTENSION}`;
  if (!existing.includes(first)) return first;
  // 既存より多く試せば必ず空きが見つかる。
  for (let suffix = 2; suffix <= existing.length + 2; suffix += 1) {
    const candidate = `${NEW_FILE_BASE}-${suffix}${NEW_FILE_EXTENSION}`;
    if (!existing.includes(candidate)) return candidate;
  }
  return first;
}

/** ファイル名の入力欄の keydown の部分集合 (KeyboardEvent はこれを満たす)。 */
export interface FileNameKeyEvent extends ImeKeyEvent {
  readonly key: string;
}

/**
 * ファイル名の入力欄で、この keydown が名前の確定・取り消しに当たるか。
 * null は入力欄 (と IME) に任せる。
 *
 * IME 変換中の Enter は候補の確定、Escape は変換の取り消しなので、名前の確定・取り消しに
 * 使わない。拾うと「背景」を確定した時点で追加・改名まで決まり、「背景.js」と続けられない (#668)。
 */
export function fileNameKeyAction(
  event: FileNameKeyEvent
): "commit" | "cancel" | null {
  if (isImeComposing(event)) return null;
  if (event.key === "Enter") return "commit";
  if (event.key === "Escape") return "cancel";
  return null;
}
