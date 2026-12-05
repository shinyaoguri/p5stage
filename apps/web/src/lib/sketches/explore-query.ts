/**
 * フィード (`/explore`) の URL のクエリ — 並びとページ送りのカーソル (#201)。
 *
 * D1 にも DOM にも触らない純ロジック。並びは 3 つ。
 *
 * - **新着** (既定。`sort` 無し) — `updated_at DESC`。カーソルは `?before=<updatedAt>.<id>`
 *   (`page-cursor.ts` — UI 刷新 U-1)
 * - **ライブ中** (`?sort=live` — UI 刷新 U-4) — 作者がいまエディタで開いている公開作品を、
 *   ライブが始まったのが新しい順に (#205 / ADR 0037)。**ページ送りは持たない** (カーソルを
 *   付けたら invalid)。同時にライブ中の作品は 1 ページに収まる数を想定していて、
 *   収まらなくなったら続きのページを足す
 * - **人気** (`?sort=trending`) — 日次 Cron が書く `trending_score` の高い順
 *   (ADR 0033 の決定 5)。カーソルは `?sort=trending&before=<id>`
 *
 * **人気のカーソルには作品 ID だけを載せる。** スコアはいいね数・作った時刻と合わせると
 * 閲覧数を逆算できる値で、閲覧数は作者にしか見せない (決定 6)。続きの境目のスコアは
 * 問い合わせの中で、その作品の行から引く (`store.ts` の `listTrendingSketches`)。
 *
 * **知らない値は `invalid`** (ページ側は 404 にして共有キャッシュに載せない)。
 * 知らない `sort`・空の `sort=`・新着の形のカーソルを人気に付けたもの、の
 * どれも同じ扱い。同じ中身に別の URL を持たせず、キャッシュの鍵を増やさない。
 * 新着を名指しする `?sort=latest` も作らない (既定の `/explore` と同じ中身になるため)。
 */

import { isSketchId } from "./id";
import {
  PAGE_CURSOR_PARAM,
  readPageCursor,
  type PageCursor,
} from "./page-cursor";

/** 並びを載せるクエリの名前。 */
export const SORT_PARAM = "sort";

/** 人気順の値。 */
export const TRENDING_SORT = "trending";

/** ライブ中の値。 */
export const LIVE_SORT = "live";

/** フィードのパス。 */
export const EXPLORE_PATH = "/explore";

/** フィードの並び。 */
export type ExploreSort = "latest" | "live" | "trending";

/** URL から読んだフィードの状態。 */
export type ExploreQuery =
  | { readonly sort: "latest"; readonly cursor: PageCursor | null }
  | { readonly sort: "live" }
  | { readonly sort: "trending"; readonly after: string | null }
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

  if (sort !== TRENDING_SORT) return { sort: "invalid" };

  const before = url.searchParams.get(PAGE_CURSOR_PARAM);
  if (before === null) return { sort: "trending", after: null };
  return isSketchId(before)
    ? { sort: "trending", after: before }
    : { sort: "invalid" };
}

/** その並びの 1 ページ目の URL (パスとクエリ)。並びの切り替えのリンクに使う。 */
export function exploreHref(sort: ExploreSort): string {
  switch (sort) {
    case "latest":
      return EXPLORE_PATH;
    case "live":
      return `${EXPLORE_PATH}?${SORT_PARAM}=${LIVE_SORT}`;
    case "trending":
      return `${EXPLORE_PATH}?${SORT_PARAM}=${TRENDING_SORT}`;
  }
}

/**
 * 人気順の続きのページの URL。カーソルは**このページに載せた最後の作品の ID**。
 *
 * 新着の `nextPageHref` と違い、今の URL の他のクエリを引き継がない。人気順の
 * URL の形はこの 2 つ (`sort` と `before`) だけなので、作り直す方が余計なものが残らない。
 */
export function trendingNextHref(lastId: string): string {
  const params = new URLSearchParams({
    [SORT_PARAM]: TRENDING_SORT,
    [PAGE_CURSOR_PARAM]: lastId,
  });
  return `${EXPLORE_PATH}?${params.toString()}`;
}
