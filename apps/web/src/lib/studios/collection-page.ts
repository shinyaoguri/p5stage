/**
 * コレクションのページとフォルダの一覧の組み立て (#762 / #917)。
 *
 * ページ (`/studios/:id/collections/:cid`) は、作業中と出された作品を 1 つの格子に混ぜる
 * (#762 の決定「案 B」)。スタジオのページは、コレクションをフォルダとして 1 行ずつ並べ、
 * 題・受付の状態・件数・縮小画・作業中の人数だけを出す。
 *
 * ここには D1 にも DOM にも触らない純ロジックだけを置く。
 */

import { collectionMessages } from "../i18n/collection";
import type { Locale } from "../i18n/locale";
import { receivingState } from "./access";
import { pickStudioLive } from "./live";
import type { LiveScopeCollection, LiveScopeSketch } from "./live";

/** フォルダの 1 行に出す縮小画の上限 (#762 の決定「案 B」)。 */
export const FOLDER_THUMBNAIL_LIMIT = 4;

/** 格子の 1 枚。出された作品 (`entry`) と作業中の作品 (`working`) の少なくとも片方がある。 */
export interface CollectionTile<E, W> {
  readonly entry: E | null;
  readonly working: W | null;
}

/**
 * 格子に並べる順。
 *
 * - 出された作品は、ページが受け取った並び (ピックが先、その後は出された古い順) のまま
 * - 出された作品が作業中なら 1 枚にまとめる (同じ作品を 2 度並べない)
 * - 出されていない作業中の作品 (雛形から派生したもの) は、ライブの新しい順のまま先頭に置く。
 *   まだ出していない作業は、出された作品の並びのどこにも当てはまらないため
 */
export function collectionTiles<
  E extends { readonly sketch: { readonly id: string } },
  W extends { readonly id: string },
>(entries: readonly E[], working: readonly W[]): CollectionTile<E, W>[] {
  const entryIds = new Set(entries.map((entry) => entry.sketch.id));
  const workingById = new Map(working.map((sketch) => [sketch.id, sketch]));
  return [
    ...working
      .filter((sketch) => !entryIds.has(sketch.id))
      .map((sketch) => ({ entry: null, working: sketch })),
    ...entries.map((entry) => ({
      entry,
      working: workingById.get(entry.sketch.id) ?? null,
    })),
  ];
}

/** フォルダの縮小画。先頭から上限まで出し、残りの件数を返す。 */
export function folderThumbnails<T>(
  items: readonly T[],
  limit: number = FOLDER_THUMBNAIL_LIMIT
): { readonly shown: readonly T[]; readonly rest: number } {
  return {
    shown: items.slice(0, limit),
    rest: Math.max(0, items.length - limit),
  };
}

/** 作業中の人数。同じ人の作品が 2 つ作業中でも 1 人と数える。 */
export function workingAuthorCount(
  working: readonly { readonly ownerId: number }[]
): number {
  return new Set(working.map((sketch) => sketch.ownerId)).size;
}

/**
 * このコレクションで作業中の作品 (ライブの新しい順)。線引きは「いま書いています」の棚と
 * 同じ (`pickStudioLive` — ADR 0090・0131)。棚と違って件数では切らない。
 */
export function workingInCollection<T extends LiveScopeSketch>(
  candidates: readonly T[],
  collection: LiveScopeCollection
): T[] {
  return pickStudioLive(candidates, [collection], Number.POSITIVE_INFINITY);
}

/**
 * コレクションを作った応答 (`POST /api/studios/:id/collections` の `{ collection: { id } }`)
 * から id を読む。作ったらそのページへ移るのに使う。読めなければ null。
 */
export function createdCollectionId(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const collection = (body as Record<string, unknown>).collection;
  if (typeof collection !== "object" || collection === null) return null;
  const id = (collection as Record<string, unknown>).id;
  return typeof id === "string" && id !== "" ? id : null;
}

/** 受付の札 (コレクションのページの見出しと、フォルダの 1 行が同じものを出す)。 */
export interface ReceivingChip {
  readonly label: string;
  /** いまの状態 (受付中) か。いまの状態はティールの塗り、それ以外は墨の枠 (ADR 0064 決定 3)。 */
  readonly now: boolean;
}

/**
 * 受付の札。出さないなら null。
 *
 * - 締切で受付を止めた後 → 受付を終えました
 * - 受付の開始の前 → 受付前 (受付を閉じたスタジオでは出さない)
 * - 締切を過ぎた (止めない指定) → 締切を過ぎました
 * - 締切か開始の日時があり、受付を閉じたスタジオでも準備中でもない → 受付中
 */
export function receivingChip(
  collection: {
    readonly deadlineAt: number | null;
    readonly opensAt: number | null;
    readonly closeAtDeadline: boolean;
    readonly draft: boolean;
  },
  archived: boolean,
  now: number,
  locale: Locale = "ja"
): ReceivingChip | null {
  const t = collectionMessages(locale);
  const receiving = receivingState(collection, now);
  if (receiving === "closed") return { label: t.closed, now: false };
  if (receiving === "before_open" && !archived) {
    return { label: t.beforeOpen, now: false };
  }
  if (collection.deadlineAt !== null && now > collection.deadlineAt) {
    return { label: t.pastDeadline, now: false };
  }
  if (
    (collection.deadlineAt !== null || collection.opensAt !== null) &&
    !archived &&
    !collection.draft
  ) {
    return { label: t.open, now: true };
  }
  return null;
}
