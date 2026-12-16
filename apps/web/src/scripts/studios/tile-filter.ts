/**
 * コレクションのページの絞り込みのチップ (#917 / #762 の決定「案 B」)。
 *
 * 1 つの格子に混ぜた作業中と出された作品を、「すべて」「作業中」「出された作品」で
 * 見分ける。画面の中で `<li>` の `hidden` を切り替えるだけで、何も引き直さない。
 * 出された作品が作業中なら、どちらの絞り込みにも出る。
 *
 * - 作業中: `SketchGrid` が作業中のカードの `<li>` に付ける `data-working`
 * - 出された作品: 各行の付け足し (`[data-entry]`) がある `<li>`
 *
 * JS が無ければチップは `hidden` のまま (切り替えられないものを見せない)。
 */

export type TileFilter = "all" | "working" | "entries";

/** そのタイルを、選んだ絞り込みで見せるか。 */
export function tileShown(
  filter: TileFilter,
  tile: { readonly working: boolean; readonly entry: boolean }
): boolean {
  if (filter === "working") return tile.working;
  if (filter === "entries") return tile.entry;
  return true;
}

function isTileFilter(value: string | undefined): value is TileFilter {
  return value === "all" || value === "working" || value === "entries";
}

/** 絞り込みのチップの持ち手。 */
export interface TileFilterControl {
  /**
   * タイルが入れ替わった (作業中の引き直し — #919)。件数を数え直し、選んである絞り込みを
   * 当て直す。作業中が無くなったら「すべて」へ戻して隠す (ページが最初に描く形と同じ)。
   */
  sync(): void;
}

/** `group` のチップを押せるようにし、`root` の中の格子の `<li>` を切り替える。 */
export function startTileFilter(
  group: HTMLElement,
  root: HTMLElement
): TileFilterControl {
  const options = [
    ...group.querySelectorAll<HTMLButtonElement>(
      "button[data-tile-filter-option]"
    ),
  ];
  let selected: TileFilter = "all";
  const tiles = () =>
    [...root.querySelectorAll<HTMLLIElement>("[data-entries] .grid > li")].map(
      (element) => ({
        element,
        working: element.hasAttribute("data-working"),
        entry: element.querySelector("[data-entry]") !== null,
      })
    );
  const apply = (filter: TileFilter): void => {
    selected = filter;
    for (const option of options) {
      option.setAttribute(
        "aria-pressed",
        option.dataset.tileFilterOption === filter ? "true" : "false"
      );
    }
    for (const tile of tiles()) tile.element.hidden = !tileShown(filter, tile);
  };
  for (const option of options) {
    option.addEventListener("click", () => {
      const value = option.dataset.tileFilterOption;
      if (isTileFilter(value)) apply(value);
    });
  }
  group.hidden = false;

  return {
    sync() {
      const all = tiles();
      for (const option of options) {
        const value = option.dataset.tileFilterOption;
        const count = option.querySelector(".tile-filter-count");
        if (count === null || !isTileFilter(value)) continue;
        count.textContent = String(
          all.filter((tile) => tileShown(value, tile)).length
        );
      }
      const working = all.some((tile) => tile.working);
      group.hidden = !working;
      apply(working ? selected : "all");
    },
  };
}
