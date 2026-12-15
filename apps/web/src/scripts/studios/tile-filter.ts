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

/** `group` のチップを押せるようにし、`root` の中の格子の `<li>` を切り替える。 */
export function startTileFilter(group: HTMLElement, root: HTMLElement): void {
  const options = [
    ...group.querySelectorAll<HTMLButtonElement>(
      "button[data-tile-filter-option]"
    ),
  ];
  const apply = (filter: TileFilter): void => {
    for (const option of options) {
      option.setAttribute(
        "aria-pressed",
        option.dataset.tileFilterOption === filter ? "true" : "false"
      );
    }
    for (const item of root.querySelectorAll<HTMLLIElement>(
      "[data-entries] .grid > li"
    )) {
      item.hidden = !tileShown(filter, {
        working: item.hasAttribute("data-working"),
        entry: item.querySelector("[data-entry]") !== null,
      });
    }
  };
  for (const option of options) {
    option.addEventListener("click", () => {
      const value = option.dataset.tileFilterOption;
      if (isTileFilter(value)) apply(value);
    });
  }
  group.hidden = false;
}
