/**
 * コレクションのページの作業中のタイルを引き直す (#919 / ADR 0144)。
 *
 * 開いたままのページで、新しく作業を始めた所属者を拾い、終えた人の札を外し、変わった画像だけを
 * 差し替える。**引くのはこのページ自身の HTML** — 誰に何を見せるかの判断 (所属・凍結・公開範囲・
 * 主催だけのコレクション・伏せたコード) をサーバの 1 か所に置いたままにし、同じ規則を JSON の
 * 応答と画面の組み立てにもう一度書かない。
 *
 * 触るのは作業中にかかわるところだけ。
 *
 * - 作業中が始まった・終わった → 札と枠。出していない作品のタイルは、終われば外す
 * - 画像の見分け (`data-live-frame`) が変わった → 新しい画像を読み終えてから差し替える。
 *   **変わらない画像は読み直さない**
 * - 作品の取り下げや印は変えない (ページを読み直したときに揃う)
 *
 * 見せてよいと確かめられない間は、画像を残さない: ページを見られなくなった (所属を外れた・
 * ログアウトした) らすぐ外して引き直しをやめ、応答が続けて得られなければ外して待つ。
 */

import { LIVE_FRAME_REFRESH_MS } from "../../lib/live/live-frame";
import { localizeTimes } from "../ui/local-time";

/** これだけ続けて引けなければ、画像を外す (見せてよいかを確かめられないまま残さない)。 */
export const REFRESH_FAILURE_LIMIT = 3;

/**
 * 次に引くまでの待ち。教室で一斉に開いたページの要求が同じ瞬間に揃わないよう、前後 1 割ずらす。
 * `random` は 0 以上 1 未満。
 */
export function refreshDelay(random: number): number {
  return Math.round(LIVE_FRAME_REFRESH_MS * (0.9 + 0.2 * random));
}

/**
 * 探すだけの根。Worker の型 (HTMLRewriter の `Element`) と重なる型検査の中では、`HTMLElement` を
 * `ParentNode` に渡せないので、使うものだけを求める。
 */
type Queryable = Pick<ParentNode, "querySelector" | "querySelectorAll">;

const FRAME = "[data-live-frame]";
const FRAME_AT = "[data-live-frame-at]";
const MARK = "[data-working-mark]";

function tilesOf(root: Queryable): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-entries] .grid > li")];
}

function isEntry(tile: HTMLElement): boolean {
  return tile.querySelector("[data-entry]") !== null;
}

/** 重ねた画像と時刻を外す (下の登録サムネイルが見える)。外すものがあったら true。 */
export function removeLiveFrame(tile: Queryable): boolean {
  const parts = tile.querySelectorAll(`${FRAME}, ${FRAME_AT}`);
  for (const part of parts) part.remove();
  return parts.length > 0;
}

/** 新しい画像を、読み終えてから差し替える。読めなければ前の画像も外す。 */
function replaceLiveFrame(tile: HTMLElement, next: HTMLElement): void {
  const image = next.querySelector<HTMLImageElement>(FRAME);
  const at = next.querySelector<HTMLElement>(FRAME_AT);
  const box = tile.querySelector(".thumb-box");
  const card = tile.querySelector(".card");
  if (image === null || at === null || box === null || card === null) return;

  const fresh = document.importNode(image, false);
  fresh.addEventListener(
    "load",
    () => {
      // 読んでいる間に、もっと新しい画像・作業の終わりが届いていた。
      if (tile.dataset.frameLoading !== fresh.dataset.liveFrame) return;
      delete tile.dataset.frameLoading;
      removeLiveFrame(tile);
      box.appendChild(fresh);
      card.appendChild(document.importNode(at, true));
      localizeTimes(tile);
    },
    { once: true }
  );
  fresh.addEventListener(
    "error",
    () => {
      if (tile.dataset.frameLoading !== fresh.dataset.liveFrame) return;
      delete tile.dataset.frameLoading;
      removeLiveFrame(tile);
    },
    { once: true }
  );
  tile.dataset.frameLoading = fresh.dataset.liveFrame ?? "";
}

function syncFrame(tile: HTMLElement, next: HTMLElement | null): void {
  const version = next?.querySelector<HTMLElement>(FRAME)?.dataset.liveFrame;
  if (next === null || version === undefined) {
    delete tile.dataset.frameLoading;
    removeLiveFrame(tile);
    return;
  }
  const shown = tile.querySelector<HTMLElement>(FRAME)?.dataset.liveFrame;
  if (version === shown || version === tile.dataset.frameLoading) return;
  replaceLiveFrame(tile, next);
}

/** 作業中の札と枠を、引き直した姿に合わせる。 */
function syncWorking(tile: HTMLElement, next: HTMLElement | null): void {
  const mark = next?.querySelector(MARK) ?? null;
  if (next === null || mark === null || !next.hasAttribute("data-working")) {
    tile.removeAttribute("data-working");
    tile.querySelector(MARK)?.remove();
    return;
  }
  tile.setAttribute("data-working", "");
  if (tile.querySelector(MARK) === null) {
    // 公開のライブの札 (`ライブ`) が付いていたら置き換える。
    tile.querySelector(".card-live")?.remove();
    tile.querySelector(".card")?.appendChild(document.importNode(mark, true));
  }
}

/** 格子を引き直した姿に合わせる。`onAdded` は足したタイルごとに呼ぶ。 */
export function applyWorkingTiles(
  section: HTMLElement,
  next: Queryable,
  onAdded: (tile: HTMLElement) => void = () => {}
): void {
  const nextEntries = next.querySelector<HTMLElement>("[data-entries]");
  const entries = section.querySelector<HTMLElement>("[data-entries]");

  // まだ何も並んでいなかったページ。格子・チップ・枠をそのまま受け取る。
  if (entries === null) {
    if (nextEntries === null) return;
    const added = document.importNode(nextEntries, true);
    const empty = section.querySelector("[data-no-entries]");
    if (empty === null) section.appendChild(added);
    else empty.replaceWith(added);
    localizeTimes(added);
    for (const tile of tilesOf(section)) onAdded(tile);
    return;
  }

  const nextTiles = new Map(
    tilesOf(next).map((tile) => [tile.dataset.tile ?? "", tile])
  );

  for (const tile of tilesOf(section)) {
    const match = nextTiles.get(tile.dataset.tile ?? "") ?? null;
    if (!isEntry(tile) && (match === null || isEntry(match))) {
      // 出していない作業中のタイル。終われば外し、その間に出していれば出した姿に替える。
      if (match === null) {
        tile.remove();
        continue;
      }
      const focused = tile.contains(document.activeElement);
      const submitted = document.importNode(match, true);
      tile.replaceWith(submitted);
      localizeTimes(submitted);
      onAdded(submitted);
      if (focused) submitted.querySelector<HTMLElement>(".card")?.focus();
      continue;
    }
    syncWorking(tile, match);
    syncFrame(tile, match);
  }

  // 新しく作業を始めた作品。引き直した並びで 1 つ前にあるタイルの後ろに入れる。
  const grid = entries.querySelector(".grid");
  const shown = new Map(
    tilesOf(section).map((tile) => [tile.dataset.tile ?? "", tile])
  );
  let previous: HTMLElement | null = null;
  for (const [id, tile] of nextTiles) {
    const current = shown.get(id);
    if (current !== undefined) {
      previous = current;
      continue;
    }
    if (grid === null || !tile.hasAttribute("data-working")) continue;
    const added = document.importNode(tile, true);
    grid.insertBefore(
      added,
      previous?.nextSibling ?? (previous === null ? grid.firstChild : null)
    );
    localizeTimes(added);
    onAdded(added);
    previous = added;
  }

  // 作業中のタイルだけが並んでいて全員が終えたら、ページが最初に描く形と同じ断りを出す。
  const empty = section.querySelector("[data-no-entries]");
  const nextEmpty = next.querySelector("[data-no-entries]");
  if (tilesOf(section).length > 0) empty?.remove();
  else if (empty === null && nextEmpty !== null) {
    entries.parentNode?.insertBefore(
      document.importNode(nextEmpty, true),
      entries
    );
  }

  // チップは作業中が 1 つも無いページには描かれていない。初めて要るようになったら足す。
  const filter = next.querySelector("[data-tile-filter]");
  if (filter !== null && entries.querySelector("[data-tile-filter]") === null) {
    entries.insertBefore(document.importNode(filter, true), entries.firstChild);
  }
  // 大きく見る枠に渡す値 (版・作業中か)。枠そのものは開いているかもしれないので差し替えない。
  const items =
    next.querySelector<HTMLElement>("[data-focus-view]")?.dataset.focusItems;
  const view = entries.querySelector<HTMLElement>("[data-focus-view]");
  if (items !== undefined && view !== null) view.dataset.focusItems = items;
}

/** 作業中の札と画像をすべて外す (見せてよいと言えなくなった)。 */
export function clearWorkingTiles(section: HTMLElement): void {
  for (const tile of tilesOf(section)) {
    if (tile.hasAttribute("data-working") && !isEntry(tile)) tile.remove();
    else {
      syncWorking(tile, null);
      syncFrame(tile, null);
    }
  }
}

export interface WorkingRefreshOptions {
  /** 格子が変わったかもしれない (引き直すたびに呼ぶ)。 */
  onChange(): void;
  /** タイルを足した。 */
  onAdded(tile: HTMLElement): void;
}

/** 引き直しを始める。画面に出ている間だけ引く。 */
export function startWorkingRefresh(
  section: HTMLElement,
  options: WorkingRefreshOptions
): void {
  const collectionId = section.dataset.collectionId ?? "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastAt = Date.now();
  let failures = 0;
  let running = false;
  let stopped = false;

  // 描いてから読むまでの間に終わった画像 (404) は、壊れた絵を残さず外す。
  section.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || !image.matches(FRAME)) return;
      const tile = image.closest("li");
      if (tile !== null) removeLiveFrame(tile);
    },
    { capture: true }
  );
  for (const image of section.querySelectorAll<HTMLImageElement>(FRAME)) {
    if (!image.complete || image.naturalWidth > 0) continue;
    const tile = image.closest("li");
    if (tile !== null) removeLiveFrame(tile);
  }

  const schedule = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (stopped || document.visibilityState !== "visible") return;
    const wait = lastAt + refreshDelay(Math.random()) - Date.now();
    timer = setTimeout(() => void refresh(), Math.max(0, wait));
  };

  const lose = (): void => {
    clearWorkingTiles(section);
    options.onChange();
  };

  const refresh = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    lastAt = Date.now();
    try {
      const response = await fetch(location.pathname, {
        headers: { Accept: "text/html" },
        cache: "no-store",
      });
      // 見られなくなった (所属を外れた・コレクションが消えた)。もう引き直さない。
      if (response.status === 404) {
        stopped = true;
        lose();
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const next = new DOMParser()
        .parseFromString(await response.text(), "text/html")
        .querySelector<HTMLElement>(
          `[data-collection-id="${CSS.escape(collectionId)}"][data-collection]`
        );
      if (next === null) throw new Error("コレクションのページを読めません");
      failures = 0;
      applyWorkingTiles(section, next, options.onAdded);
      options.onChange();
      // 所属を外れた・ログアウトした (外に開いているスタジオは 200 のまま作業中だけが消える)。
      if (next.dataset.refreshWorking === undefined) stopped = true;
    } catch {
      failures += 1;
      if (failures === REFRESH_FAILURE_LIMIT) lose();
    } finally {
      running = false;
      schedule();
    }
  };

  document.addEventListener("visibilitychange", schedule);
  schedule();
}
