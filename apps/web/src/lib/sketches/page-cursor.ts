/**
 * 一覧のページ送りのカーソル (UI 刷新 U-1 / #163)。
 *
 * D1 にも DOM にも触らない純ロジック。一覧は `updated_at DESC` で並ぶので、
 * 「前のページの最後の作品より古いもの」を次のページとして引く (キーセット方式)。
 *
 * **OFFSET を使わない。** 一覧は保存のたびに並びが動くので、件数で飛ばすと
 * ページの境目で同じ作品が 2 度出たり、1 件抜けたりする。最後の作品を鍵にすれば、
 * 前の作品が更新されて上へ移っても、続きは続きのまま引ける。
 *
 * `updated_at` は同じ値が並びうる (同じミリ秒に保存された作品・種) ので、
 * 作品 ID を第 2 の鍵にして順序を全順序にする。
 */

import { isSketchId } from "./id";

/** 前のページの最後の作品。ここより後ろ (古い側) が次のページ。 */
export interface PageCursor {
  readonly updatedAt: number;
  readonly id: string;
}

/** カーソルを載せるクエリの名前。 */
export const PAGE_CURSOR_PARAM = "before";

/** 時刻と ID の区切り。ID (base64url) には現れない字を使う。 */
const SEPARATOR = ".";

/** URL に載せる形 (`<updatedAt>.<id>`) にする。 */
export function formatPageCursor(cursor: PageCursor): string {
  return `${String(cursor.updatedAt)}${SEPARATOR}${cursor.id}`;
}

/**
 * URL から来た値を読む。形が違えば null。
 *
 * 存在の確認ではなく足切り — 形さえ合っていれば、指す作品が消えていても
 * 「その時刻より古いもの」として普通に引ける。
 */
export function parsePageCursor(value: string): PageCursor | null {
  const at = value.indexOf(SEPARATOR);
  if (at <= 0) return null;

  const time = value.slice(0, at);
  const id = value.slice(at + SEPARATOR.length);

  // 先頭の 0 や符号・指数表記を許さない (同じ位置に複数の綴りを持たせない)。
  if (!/^(0|[1-9][0-9]*)$/.test(time)) return null;
  const updatedAt = Number(time);
  if (!Number.isSafeInteger(updatedAt)) return null;

  if (!isSketchId(id)) return null;

  return { updatedAt, id };
}

/** URL のクエリから読んだカーソルの状態。 */
export type PageCursorQuery =
  | { readonly kind: "first" }
  | { readonly kind: "after"; readonly cursor: PageCursor }
  | { readonly kind: "invalid" };

/**
 * ページの URL からカーソルを読む。
 *
 * 無ければ 1 ページ目、形が違えば `invalid` (ページ側は 404 にする)。
 * 空の値 (`?before=`) も形違いとして扱う — 1 ページ目と同じ中身に別の URL を
 * 持たせない。
 */
export function readPageCursor(url: URL): PageCursorQuery {
  const raw = url.searchParams.get(PAGE_CURSOR_PARAM);
  if (raw === null) return { kind: "first" };
  const cursor = parsePageCursor(raw);
  return cursor === null ? { kind: "invalid" } : { kind: "after", cursor };
}

/** 1 ページぶんの結果。 */
export interface Page<T> {
  readonly items: readonly T[];
  /** 続きがあれば、そのカーソル。無ければ null。 */
  readonly next: PageCursor | null;
}

/**
 * `LIMIT 件数 + 1` で引いた行を 1 ページに切る。
 *
 * 1 件多く引けたら続きがある。件数を数える問い合わせを別に打たずに済む。
 * カーソルは**このページに載せた最後の作品**から作る (余分に引いた 1 件ではない
 * — それを鍵にすると次のページの先頭から抜ける)。
 */
export function toPage<T extends PageCursor>(
  rows: readonly T[],
  limit: number
): Page<T> {
  if (rows.length <= limit) return { items: rows, next: null };

  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next:
      last === undefined ? null : { updatedAt: last.updatedAt, id: last.id },
  };
}

/**
 * 続きのページの URL を、今のページの URL から作る。
 *
 * 他のクエリ (検索語の `q`) はそのまま残し、カーソルだけ差し替える。
 * 返すのはパスとクエリだけ (同じオリジンの中のリンクなので)。
 */
export function nextPageHref(current: URL, next: PageCursor): string {
  const url = new URL(current.href);
  url.searchParams.set(PAGE_CURSOR_PARAM, formatPageCursor(next));
  return `${url.pathname}${url.search}`;
}

/**
 * 1 ページ目の URL を、今のページの URL から作る (#226)。
 *
 * 続きのページが空だったとき (最後の 1 件が消えた直後などに踏む) の戻り先。
 * `nextPageHref` と同じく他のクエリ (検索語の `q`) は残し、カーソルだけ外す。
 */
export function firstPageHref(current: URL): string {
  const url = new URL(current.href);
  url.searchParams.delete(PAGE_CURSOR_PARAM);
  return `${url.pathname}${url.search}`;
}
