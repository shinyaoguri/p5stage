/**
 * スタジオのページの、コレクションごとの主催の操作 (#397 / ADR 0086)。
 *
 * 編集・メンバーに見せる・進み具合・系譜・削除を、コレクションの見出しの「…」メニューに
 * まとめる。回ごとに同じ操作の列がむき出しで並び、作品より目立っていたため。コレクションの
 * 並べ替えは設定ページに移した。中の作品の並べ替え (#1417) は、描いてあればここから開く。
 *
 * メニューの器 (`[data-collection-menu]`) はページが描き、項目はここで組む
 * (開閉の作法は共通の `DropdownMenu`)。器が持つもの:
 *
 * - `data-collection-title` 支援技術へ渡すメニューの名前に使う
 * - `data-progress-url` / `data-lineage-url` (雛形があるときだけ) 主催だけのページ
 * - `data-hosts-only` 主催だけのコレクションなら「メンバーに見せる」を出す
 * - `data-results` 結果の発表 (#533 / ADR 0093)。`unpublished` (印があって未発表) なら
 *   「結果を発表する」、`published` なら「結果を伏せる」を出す。印が無ければ付けない
 *
 * 編集・作品の並べ替え・上演の案内 (#1451) は、コレクションの中に描いた
 * `<dialog data-collection-edit>` / `<dialog data-entry-order>` / `<dialog data-show-dialog>` を開く。
 */

import { collectionPageMessages } from "../../lib/i18n/collection-page";
import { pageLocale } from "../ui/page-locale";
import { DropdownMenu, makeMenuItem, makeMenuSeparator } from "../ui/menu";
import type { IconName } from "../ui/toolbar-button";

import {
  deleteCollection,
  revealCollection,
  setResultsPublished,
} from "./studio-forms";

const t = collectionPageMessages(pageLocale());

/** メニューの項目のうち、ページを移るもの。同じタブで開く (主催の作業の続き)。 */
function menuLink(
  label: string,
  href: string,
  icon: IconName,
  marker: string
): HTMLAnchorElement {
  const item = makeMenuItem({ label, icon });
  const link = document.createElement("a");
  link.className = item.className;
  link.href = href;
  link.dataset[marker] = "";
  while (item.firstChild !== null) link.appendChild(item.firstChild);
  return link;
}

export function startCollectionMenu(host: HTMLElement, studioId: string): void {
  const collection = host.closest<HTMLElement>("[data-collection]");
  const collectionId = collection?.dataset.collectionId;
  const toggle = host.querySelector<HTMLButtonElement>(
    "[data-collection-menu-toggle]"
  );
  if (!collection || collectionId === undefined || toggle === null) return;
  // 失敗の文は見出しの下の `[data-collection-status]` に出す (コレクションの中で最初の
  // `[data-form-status]`。`setStatus` は器の中の最初の 1 つに書く)。
  const status = collection;
  const title = host.dataset.collectionTitle ?? "";

  const menu = new DropdownMenu(host, toggle, {
    id: `collection-menu-${collectionId}`,
    label: t.menuOf(title),
  });

  const edit = collection.querySelector<HTMLDialogElement>(
    "dialog[data-collection-edit]"
  );
  const items: HTMLElement[] = [];
  // 閉じたときにフォーカスを開閉ボタンへ戻せるよう、先にボタンへ戻してから開く
  // (項目は閉じたメニューの中に隠れるので、戻し先にならない)。
  const opens = (dialog: HTMLDialogElement) => () => {
    menu.closeAndFocus();
    dialog.showModal();
  };
  if (edit !== null) {
    items.push(
      makeMenuItem({ label: t.edit, icon: "settings", onClick: opens(edit) })
    );
  }
  const order = collection.querySelector<HTMLDialogElement>(
    "dialog[data-entry-order]"
  );
  if (order !== null) {
    items.push(
      makeMenuItem({ label: t.reorder, icon: "reorder", onClick: opens(order) })
    );
  }
  const show = collection.querySelector<HTMLDialogElement>(
    "dialog[data-show-dialog]"
  );
  if (show !== null) {
    items.push(
      makeMenuItem({
        label: t.showEdit,
        icon: "broadcast",
        onClick: opens(show),
      })
    );
  }
  if (host.dataset.hostsOnly !== undefined) {
    items.push(
      makeMenuItem({
        label: t.reveal,
        icon: "visibility",
        onClick: () => {
          menu.closeAndFocus();
          void revealCollection(studioId, collectionId, status);
        },
      })
    );
  }
  const results = host.dataset.results;
  if (results === "unpublished" || results === "published") {
    const publish = results === "unpublished";
    items.push(
      makeMenuItem({
        label: publish ? t.publishResults : t.hideResults,
        icon: publish ? "broadcast" : "visibility",
        onClick: () => {
          menu.closeAndFocus();
          void setResultsPublished(studioId, collectionId, publish, status);
        },
      })
    );
  }
  const progress = host.dataset.progressUrl;
  if (progress !== undefined) {
    items.push(menuLink(t.progress, progress, "person", "progressLink"));
  }
  const lineage = host.dataset.lineageUrl;
  if (lineage !== undefined) {
    items.push(menuLink(t.lineage, lineage, "split", "lineageLink"));
  }
  items.push(makeMenuSeparator());
  items.push(
    makeMenuItem({
      label: t.delete,
      icon: "trash",
      onClick: () => {
        menu.closeAndFocus();
        void deleteCollection(studioId, collectionId, status);
      },
    })
  );
  for (const item of items) menu.body.appendChild(item);
  // 項目が揃ったら開閉ボタンを押せるようにする (E2E の待ち合わせにも使う)。
  toggle.disabled = false;
}
