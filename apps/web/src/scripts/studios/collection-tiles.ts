/**
 * コレクションのページの格子に付ける手当て (絞り込みのチップ — #917、1 本を大きく見る枠 — #918)。
 *
 * まとめて持つのは、作業中の引き直し (#919) でタイルが入れ替わるため。誰もいなかったページに
 * 最初の作業中のタイルが届いたときは、格子・チップ・枠がそのとき初めて現れる。
 */

import { parseFocusItems } from "../../lib/studios/collection-focus";
import { startCollectionFocus, type CollectionFocus } from "./collection-focus";
import { startTileFilter, type TileFilterControl } from "./tile-filter";

export interface CollectionTiles {
  /** 格子の中身が変わった。件数・並び・押し方を今の DOM に合わせる。 */
  sync(): void;
}

export function startCollectionTiles(section: HTMLElement): CollectionTiles {
  let filter: TileFilterControl | null = null;
  let focus: CollectionFocus | null = null;

  const sync = (): void => {
    const group = section.querySelector<HTMLElement>("[data-tile-filter]");
    if (filter !== null) filter.sync();
    else if (group !== null) filter = startTileFilter(group, section);

    const grid = section.querySelector<HTMLElement>("[data-entries]");
    const dialog = section.querySelector<HTMLDialogElement>(
      "dialog[data-focus-view]"
    );
    const items = parseFocusItems(dialog?.dataset.focusItems);
    if (grid === null || dialog === null || items === null) return;
    if (focus !== null) focus.sync(items);
    else {
      focus = startCollectionFocus(
        dialog,
        grid,
        items,
        dialog.dataset.assetsOrigin || null
      );
    }
  };
  sync();
  return { sync };
}
