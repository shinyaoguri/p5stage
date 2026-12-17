/**
 * トップページの「スタジオ」の棚 (#455 / ADR 0116 の決定 3)。
 *
 * スタジオの一覧 (`/explore/studios`) と同じ並びの先頭から、`STUDIO_SHELF_SIZE` 件を出す。
 * **作品の少ないスタジオは棚に出さない** (タグの棚の `MIN_SHELF_CARDS` と同じ — 入口で
 * 「作品が少ない」を見せない)。出すスタジオが無ければ null で、トップはカードの代わりに
 * 見出しと 1 行の案内だけを出す (スタジオへの入口は残す — ADR 0155)。
 */

import type { ListedStudio } from "../studios/listing";
import { listPublicStudios } from "../studios/store";

import { MIN_SHELF_CARDS } from "./tag-shelves";

/** 棚に並べるスタジオの数 (広い画面の 1 行)。 */
export const STUDIO_SHELF_SIZE = 4;

/**
 * 棚の候補として引く数。作品の少ないスタジオを落とした後にも埋まるよう、棚の数より多く引く。
 * 並びは一覧と同じなので、ここで落ちたスタジオは一覧で見られる。
 */
const SHELF_CANDIDATES = 48;

/** 一覧の並びから、棚に出すスタジオを選ぶ。 */
export function pickStudioShelf(
  studios: readonly ListedStudio[]
): readonly ListedStudio[] | null {
  const shelf = studios
    .filter((studio) => studio.works >= MIN_SHELF_CARDS)
    .slice(0, STUDIO_SHELF_SIZE);
  return shelf.length === 0 ? null : shelf;
}

export async function loadStudioShelf(
  db: D1Database,
  now: number
): Promise<readonly ListedStudio[] | null> {
  return pickStudioShelf(await listPublicStudios(db, now, SHELF_CANDIDATES));
}
