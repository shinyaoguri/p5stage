/**
 * 一覧の無限スクロール (UI 刷新 U-1 / #163)。
 *
 * **「次へ」のリンクの上に乗せるだけ。** JS が無くても一覧はそのリンクで辿れ、
 * ここはリンクが画面に近づいたときに先回りして押しておく役。次のページの HTML を
 * そのまま引き、カードと新しい「次へ」を取り出して今のページへ足す — 一覧の
 * 組み立て (サムネイルの URL・作者の出し方) をサーバ側の 1 か所に保ったまま、
 * JSON の API を別に持たずに済む。
 *
 * 取れなければリンクを残して止まる。押せば普通のページ送りとして働くので、
 * 失敗しても続きに行けなくなることはない。
 */

/** 一覧の器のセレクタ。中にカードの `ul` と「次へ」のリンクを持つ。 */
export const INFINITE_LIST_SELECTOR = "[data-infinite-list]";
const ITEMS_SELECTOR = "[data-infinite-items]";
const NEXT_SELECTOR = "[data-infinite-next]";

/** 画面の下端からどれだけ手前で読み始めるか。 */
const PRELOAD_MARGIN = "600px";

export interface InfiniteListOptions {
  /**
   * 読み込んだカードを一覧へ足す**前に**呼ぶ。足すカードだけを入れた断片を渡す。
   *
   * 最初からあるカードにクライアントが手を入れるもの (時刻を閲覧者のタイムゾーンで
   * 描き直す — #230) が、読み込んだカードにも同じことをするため。足す前に済ませるので、
   * 手を入れる前の姿は画面に出ない。
   */
  beforeAppend?: (cards: DocumentFragment) => void;
}

export function startInfiniteList(
  root: HTMLElement,
  options: InfiniteListOptions = {}
): void {
  const items = root.querySelector<HTMLElement>(ITEMS_SELECTOR);
  const next = root.querySelector<HTMLAnchorElement>(NEXT_SELECTOR);
  if (items === null || next === null) return;
  if (typeof IntersectionObserver === "undefined") return;

  let loading = false;

  const observer = new IntersectionObserver(
    (entries) => {
      if (loading) return;
      if (!entries.some((entry) => entry.isIntersecting)) return;
      loading = true;
      root.setAttribute("aria-busy", "true");
      void loadNext(items, next, options.beforeAppend)
        .then((more) => {
          // 足した後もまだ画面の中にリンクがあれば (画面が高い)、観測し直して
          // もう 1 ページ読む。`observe` し直すと交差の判定がやり直される。
          observer.unobserve(next);
          if (more) observer.observe(next);
          else observer.disconnect();
        })
        .catch(() => {
          // 読めなかった。リンクは残っているので、押せば普通に進める。
          observer.disconnect();
        })
        .finally(() => {
          loading = false;
          root.removeAttribute("aria-busy");
        });
    },
    { rootMargin: `0px 0px ${PRELOAD_MARGIN} 0px` }
  );
  observer.observe(next);
}

/**
 * 次のページを 1 枚足す。続きがまだあれば true。
 *
 * 続きが無ければリンクの欄ごと外す。読めなかったときは投げる (リンクは触らない)。
 */
async function loadNext(
  items: HTMLElement,
  next: HTMLAnchorElement,
  beforeAppend: InfiniteListOptions["beforeAppend"]
): Promise<boolean> {
  const response = await fetch(next.href, { headers: { Accept: "text/html" } });
  if (!response.ok) throw new Error(String(response.status));

  const doc = new DOMParser().parseFromString(
    await response.text(),
    "text/html"
  );
  const incoming = doc.querySelector(
    `${INFINITE_LIST_SELECTOR} ${ITEMS_SELECTOR}`
  );
  if (incoming === null) throw new Error("一覧が見つかりません");

  // 別の文書の要素なので、取り込んでから足す。
  const cards = document.createDocumentFragment();
  for (const card of Array.from(incoming.children)) {
    cards.appendChild(document.importNode(card, true));
  }
  beforeAppend?.(cards);
  items.appendChild(cards);

  const following = doc.querySelector<HTMLAnchorElement>(
    `${INFINITE_LIST_SELECTOR} ${NEXT_SELECTOR}`
  );
  if (following === null) {
    next.closest(".pager")?.remove();
    next.remove();
    return false;
  }
  // href はそのページの URL からの相対ではなくパスで出している (`nextPageHref`)
  // ので、属性の値をそのまま写せる。
  next.setAttribute("href", following.getAttribute("href") ?? "");
  return true;
}
