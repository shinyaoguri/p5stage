/**
 * コレクションの編集のダイアログ (#1486 / ADR 1461)。変えた欄から自動で保存する。
 *
 * 1 つの API がまとめて受け取るので、送るのはいつも全部の欄。確かめの答えを待つ間のチェックを
 * 混ぜないよう、送ってよい値だけを `wanted` に読み取って送る。
 */

import { autosaveMessages } from "../../lib/i18n/autosave";
import { collectionMessages } from "../../lib/i18n/collection";
import { IDLE_MS, type Collected } from "../autosave/auto-saver";
import { startAutoSaveDialog } from "../autosave/autosave-dialog";
import { setFieldError } from "../autosave/field-error";
import { saveRequest } from "../autosave/save-request";
import { startAutoSave } from "../autosave/save-state";
import { askConfirm, type ConfirmOptions } from "../ui/confirm-dialog";
import { pageLocale } from "../ui/page-locale";

import {
  collectionUrl,
  fillDeadline,
  readCollectionForm,
  REVEAL_CONFIRM,
  type CollectionPayload,
} from "./studio-forms";

const auto = autosaveMessages(pageLocale());
const t = collectionMessages(pageLocale());

/** 日時・数・URL は、打つ途中の形も値として読める。欄を離れるまで待ち、放っておいても送る。 */
export const VALUE_IDLE_MS = 5_000;

/** 準備中を外して、コレクションをメンバーに見せる前の確認。 */
const UNDRAFT_CONFIRM: ConfirmOptions = {
  title: t.undraftAsk,
  body: t.undraftNote,
  confirmLabel: t.reveal,
};

/** 欄の名前と、送る値の名前。違うものだけ。 */
const KEYS: Readonly<Record<string, keyof CollectionPayload>> = {
  opens: "opensAt",
  deadline: "deadlineAt",
};

/** メンバーに見せる向きの変更なら、送る前に確かめること。 */
export function memberFacingConfirm(
  before: Pick<CollectionPayload, "draft" | "hostsOnly">,
  name: string,
  checked: boolean
): ConfirmOptions | null {
  if (checked) return null;
  if (name === "draft") return UNDRAFT_CONFIRM;
  // 準備中なら、外してもまだ誰にも見えない。
  return name === "hostsOnly" && !before.draft ? REVEAL_CONFIRM : null;
}

export function startCollectionEdit(
  dialog: HTMLDialogElement,
  studioId: string
): void {
  const root = dialog.querySelector<HTMLElement>("[data-save-state-root]");
  const form = dialog.querySelector<HTMLFormElement>(
    "form[data-collection-form]"
  );
  const collectionId = form?.dataset.collectionId;
  if (!root || !form || collectionId === undefined) return;
  fillDeadline(form);

  const boxes = [
    ...form.querySelectorAll<HTMLInputElement>("input[type='checkbox']"),
  ];
  const typed = [
    ...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input[name]:not([type='checkbox']), textarea[name]"
    ),
  ];

  let wanted = readCollectionForm(form);
  let saved = JSON.stringify(wanted);

  /** 欄の値を読み取る。確かめを待つチェックは、答えが出てから。 */
  const take = (name: string): void => {
    const key = KEYS[name] ?? (name as keyof CollectionPayload);
    wanted = { ...wanted, [key]: readCollectionForm(form)[key] };
  };

  /** 欄ごとの、受け取れない理由。 */
  const reasonOf = (
    field: HTMLInputElement | HTMLTextAreaElement
  ): string | null => {
    const { opensAt, deadlineAt, closeAtDeadline, title } = wanted;
    if (field.name === "title") return title.trim() === "" ? auto.blank : null;
    if (field.name === "opens") {
      if (field.validity.badInput || opensAt === undefined) return t.badDate;
      return opensAt !== null && deadlineAt != null && opensAt >= deadlineAt
        ? t.opensTooLate
        : null;
    }
    if (field.name === "deadline") {
      if (field.validity.badInput || deadlineAt === undefined) return t.badDate;
      return closeAtDeadline && deadlineAt === null ? t.needsDeadline : null;
    }
    if (field.type === "number" && !field.validity.valid) {
      const { min, max } = field as HTMLInputElement;
      return t.badNumber(min, max);
    }
    return null;
  };

  const collect = (): Collected => {
    let invalid = false;
    for (const field of typed) {
      const reason = reasonOf(field);
      setFieldError(field, reason);
      invalid ||= reason !== null;
    }
    const now = JSON.stringify(wanted);
    if (!invalid && now === saved) return { kind: "clean" };
    if (invalid) return { kind: "invalid" };
    return {
      kind: "ready",
      send: () =>
        saveRequest(
          collectionUrl(studioId, collectionId),
          "PATCH",
          JSON.parse(now)
        ),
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
  form.addEventListener("input", ({ target }) => {
    const field = typed.find((one) => one === target);
    if (field === undefined) return;
    take(field.name);
    const prose = field.name === "title" || field.name === "description";
    saver.touch(prose ? IDLE_MS : VALUE_IDLE_MS);
  });
  form.addEventListener("focusout", ({ target }) => {
    if (typed.some((field) => field === target)) saver.commit();
  });
  form.addEventListener("change", ({ target }) => {
    const box = boxes.find((one) => one === target);
    if (box === undefined) return;
    void (async () => {
      const confirm = memberFacingConfirm(wanted, box.name, box.checked);
      if (confirm !== null && !(await askConfirm(confirm))) {
        box.checked = true;
        return;
      }
      take(box.name);
      saver.commit();
    })();
  });

  startAutoSaveDialog(dialog, saver, {
    // 題・締切・札など、ページの多くの所が変わる。
    closed: (changed) => {
      if (changed) location.reload();
    },
  });
}
