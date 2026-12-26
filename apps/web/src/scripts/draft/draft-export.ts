/**
 * このブラウザに残った未保存の下書きを、まとめて 1 つの ZIP にする (#1236)。
 *
 * 閉じた Beta の `/edit` が使う。サーバーには何も送らない。
 */

import { archiveFolderName } from "../../lib/archive/folder-name";
import { zipStream, type ZipEntry } from "../../lib/archive/zip";
import { betaMessages } from "../../lib/i18n/beta";
import { pageLocale } from "../ui/page-locale";
import { createStore, type Store } from "../storage/idb-store";
import { isDraftKey, LEGACY_NEW_DRAFT_KEY, parseDraft } from "./draft";
import type { SketchDraft } from "./draft";

const t = betaMessages(pageLocale());

export interface StoredDraft {
  /** ほかの下書きと重ならない、フォルダ名に使える識別子。 */
  readonly id: string;
  readonly draft: SketchDraft;
}

/** 古い形で残っているキー (`draft-store.ts` が移す前)。 */
const LEGACY_KEYS: ReadonlySet<string> = new Set([
  "current",
  LEGACY_NEW_DRAFT_KEY,
]);

/**
 * 残っている下書きを新しい順に読む。読めなければ投げる (「無い」と取り違えると、取り出せるはずの
 * 下書きを見せずに本番へ送ってしまう)。壊れた 1 件は飛ばし、その数を `unreadable` で返す。
 */
export async function listDrafts(
  store: Store<unknown> = createStore<unknown>("drafts")
): Promise<{ readonly drafts: StoredDraft[]; readonly unreadable: number }> {
  const drafts: StoredDraft[] = [];
  let unreadable = 0;
  for (const [key, value] of await store.entries()) {
    if (!isDraftKey(key) && !LEGACY_KEYS.has(key)) continue;
    const draft = parseDraft(value);
    if (draft === null) unreadable += 1;
    else drafts.push({ id: key.replace(/[^\w-]+/g, "-"), draft });
  }
  drafts.sort((a, b) => b.draft.savedAt - a.draft.savedAt);
  return { drafts, unreadable };
}

/** ZIP の項目。下書きごとにフォルダを分け、同じ名前の作品が混ざらないよう識別子を付ける。 */
export function draftEntries(drafts: readonly StoredDraft[]): ZipEntry[] {
  const encoder = new TextEncoder();
  return drafts.flatMap(({ id, draft }) => {
    const folder = `${archiveFolderName(draft.title ?? "", t.untitled)} (${id})`;
    return Object.entries(draft.files).map(([name, text]) => ({
      name: `p5stage-beta/${folder}/${name}`,
      kind: "deflate" as const,
      data: encoder.encode(text),
      modifiedAt: draft.savedAt,
    }));
  });
}

export function draftsZip(
  drafts: readonly StoredDraft[],
  now: number
): Promise<Blob> {
  return new Response(zipStream(draftEntries(drafts), now)).blob();
}
