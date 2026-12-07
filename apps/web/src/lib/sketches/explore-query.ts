/**
 * フィード (`/explore`) の URL のクエリ — 並びとページ送りのカーソル (#201)。
 *
 * D1 にも DOM にも触らない純ロジック。並びは 2 つ。
 *
 * - **新着** (既定。`sort` 無し) — `updated_at DESC`。カーソルは `?before=<updatedAt>.<id>`
 *   (`page-cursor.ts` — UI 刷新 U-1)
 * - **ライブ中** (`?sort=live` — UI 刷新 U-4) — 作者がいまエディタで開いている公開作品を、
 *   ライブが始まったのが新しい順に (#205 / ADR 0037)。**ページ送りは持たない** (カーソルを
 *   付けたら invalid)。同時にライブ中の作品は 1 ページに収まる数を想定していて、
 *   収まらなくなったら続きのページを足す
 *
 * **取り除いた並びは `retired`** (ページ側は新着へ 301)。人気 (`?sort=trending`) は
 * ADR 0033 の決定 5 で足し、ADR 0051 で取り除いた。共有・ブックマークされたリンクを
 * 404 で切らないよう、カーソルの有無や形に依らず新着の 1 ページ目へ逃がす。
 *
 * **知らない値は `invalid`** (ページ側は 404 にして共有キャッシュに載せない)。
 * 知らない `sort`・空の `sort=`・ライブにカーソルを付けたもの、の
 * どれも同じ扱い。同じ中身に別の URL を持たせず、キャッシュの鍵を増やさない。
 * 新着を名指しする `?sort=latest` も作らない (既定の `/explore` と同じ中身になるため)。
 */

import {
  PAGE_CURSOR_PARAM,
  readPageCursor,
  type PageCursor,
} from "./page-cursor";

/** 並びを載せるクエリの名前。 */
export const SORT_PARAM = "sort";

/** 取り除いた並びの値 (ADR 0051)。来たら新着へ逃がす。 */
const RETIRED_SORTS: ReadonlySet<string> = new Set(["trending"]);

/** ライブ中の値。 */
export const LIVE_SORT = "live";

/** フィードのパス。 */
export const EXPLORE_PATH = "/explore";

/** フィードの並び。 */
export type ExploreSort = "latest" | "live";

/** URL から読んだフィードの状態。 */
export type ExploreQuery =
  | { readonly sort: "latest"; readonly cursor: PageCursor | null }
  | { readonly sort: "live" }
  | { readonly sort: "retired" }
  | { readonly sort: "invalid" };

/** フィードの URL から、並びとカーソルを読む。 */
export function readExploreQuery(url: URL): ExploreQuery {
  const sort = url.searchParams.get(SORT_PARAM);

  if (sort === null) {
    const cursor = readPageCursor(url);
    if (cursor.kind === "invalid") return { sort: "invalid" };
    return {
      sort: "latest",
      cursor: cursor.kind === "after" ? cursor.cursor : null,
    };
  }

  if (sort === LIVE_SORT) {
    // 続きのページは無い。カーソルの付いた URL を 1 ページ目と同じ中身で返さない。
    return url.searchParams.has(PAGE_CURSOR_PARAM)
      ? { sort: "invalid" }
      : { sort: "live" };
  }

  return RETIRED_SORTS.has(sort) ? { sort: "retired" } : { sort: "invalid" };
}

/** その並びの 1 ページ目の URL (パスとクエリ)。並びの切り替えのリンクに使う。 */
export function exploreHref(sort: ExploreSort): string {
  switch (sort) {
    case "latest":
      return EXPLORE_PATH;
    case "live":
      return `${EXPLORE_PATH}?${SORT_PARAM}=${LIVE_SORT}`;
  }
}
