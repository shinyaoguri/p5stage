/**
 * コレクションの編集のダイアログ (#1526)。変えたら自動で保存する (ADR 1461)。
 *
 * 変えた項目だけを送る。別のタブで足した作品や書き換えた題を、開いたままの古い値で戻さない。
 */

import { autosaveMessages } from "../../lib/i18n/autosave";
import { userCollectionMessages } from "../../lib/i18n/user-collection";
import type { Collected } from "../autosave/auto-saver";
import { startAutoSaveDialog } from "../autosave/autosave-dialog";
import { setFieldError } from "../autosave/field-error";
import { saveRequest } from "../autosave/save-request";
import { startAutoSave } from "../autosave/save-state";
import {
  readOrder,
  refreshMoveButtons,
  sendJson,
  startRowMoves,
} from "../studios/studio-forms";
import { frameDialog } from "../ui/dialog-frame";
import { askIrreversible } from "../ui/irreversible-confirm";
import { pageLocale } from "../ui/page-locale";

const auto = autosaveMessages(pageLocale());
const t = userCollectionMessages(pageLocale());

/** 作った直後に付ける印。編集を開いて、名前を付けられるようにする。 */
export const EDIT_PARAM = "edit";

export function startEditCollection(main: HTMLElement): void {
  const url = `/api/collections/${main.dataset.userCollection ?? ""}`;
  const dialog = main.querySelector<HTMLDialogElement>("[data-edit-dialog]");
  const open = main.querySelector<HTMLButtonElement>("[data-edit-open]");
  const root = dialog?.querySelector<HTMLElement>("[data-save-state-root]");
  const form = dialog?.querySelector<HTMLFormElement>("[data-edit-form]");
  if (!dialog || !open || !root || !form) return;
  const title = form.elements.namedItem("title") as HTMLInputElement;
  const description = form.elements.namedItem(
    "description"
  ) as HTMLTextAreaElement;
  const listed = form.elements.namedItem("public") as HTMLInputElement;
  const list = form.querySelector<HTMLElement>("[data-order-list]");

  const read = () => ({
    title: title.value,
    description: description.value,
    visibility: listed.checked ? "public" : "unlisted",
    order: list === null ? [] : readOrder(list),
  });
  let saved = read();

  const collect = (): Collected => {
    const now = read();
    const blank = now.title.trim() === "";
    setFieldError(title, blank ? auto.blank : null);
    if (blank) return { kind: "invalid" };
    const changes: Record<string, unknown> = {};
    if (now.title !== saved.title) changes.title = now.title;
    if (now.description !== saved.description)
      changes.description = now.description;
    if (now.visibility !== saved.visibility)
      changes.visibility = now.visibility;
    const remove = saved.order.filter((id) => !now.order.includes(id));
    if (remove.length > 0) changes.remove = remove;
    const kept = saved.order.filter((id) => now.order.includes(id));
    if (kept.join(" ") !== now.order.join(" ")) changes.order = now.order;
    if (Object.keys(changes).length === 0) return { kind: "clean" };
    return {
      kind: "ready",
      send: () => saveRequest(url, "PATCH", changes),
      settled: () => {
        saved = now;
      },
    };
  };
  const saver = startAutoSave(root, collect);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saver.commit();
  });
  form.addEventListener("input", () => saver.touch());
  form.addEventListener("change", () => saver.commit());
  if (list !== null) {
    startRowMoves(list, () => saver.touch());
    list.addEventListener("click", (event) => {
      const item = (event.target as Element | null)
        ?.closest("[data-remove]")
        ?.closest<HTMLElement>("[data-order-item]");
      if (!item) return;
      const beside = item.nextElementSibling ?? item.previousElementSibling;
      item.remove();
      refreshMoveButtons(list);
      beside?.querySelector<HTMLButtonElement>("[data-remove]")?.focus();
      saver.touch();
    });
    refreshMoveButtons(list);
  }

  const erase = form.querySelector<HTMLButtonElement>("[data-delete]");
  erase?.addEventListener("click", () => {
    void askIrreversible(
      {
        title: t.deleteAsk,
        body: t.deleteNote,
        confirmLabel: t.delete,
        danger: true,
        run: async () => {
          const result = await sendJson(url, "DELETE");
          return result.ok ? null : result.message;
        },
      },
      "personalCollections"
    ).then((deleted) => {
      if (!deleted) return;
      saver.stop();
      location.assign(erase.dataset.delete ?? "/");
    });
  });

  startAutoSaveDialog(dialog, saver, {
    closed: (changed) => {
      if (changed) location.reload();
    },
  });
  frameDialog(dialog);
  open.addEventListener("click", () => dialog.showModal());
  open.disabled = false;

  const here = new URL(location.href);
  if (here.searchParams.has(EDIT_PARAM)) {
    here.searchParams.delete(EDIT_PARAM);
    history.replaceState(history.state, "", here);
    dialog.showModal();
    title.select();
  }
}
