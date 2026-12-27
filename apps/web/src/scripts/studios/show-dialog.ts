/** 上演の案内と結果を書くダイアログ (#1451 / ADR 1451)。 */

import { collectionPageMessages } from "../../lib/i18n/collection-page";
import { deadlineFromLocalValue } from "../../lib/studios/deadline";
import { pageLocale } from "../ui/page-locale";

import {
  resetCollectionForm,
  sendJson,
  setStatus,
  whileBusy,
} from "./studio-forms";

const t = collectionPageMessages(pageLocale());

export function startShowDialog(dialog: HTMLDialogElement, url: string): void {
  const form = dialog.querySelector("form");
  const works = dialog.querySelector<HTMLElement>("[data-shown]");
  const submit = dialog.querySelector<HTMLButtonElement>("[type='submit']");
  if (form === null || works === null || submit === null) return;

  const held = () => new FormData(form).get("state") === "held";
  const refresh = (): void => {
    works.hidden = !held();
  };
  const send = (button: HTMLButtonElement, payload: object): void => {
    void whileBusy(button, async () => {
      const result = await sendJson(url, "PUT", payload);
      if (result.ok) location.reload();
      else setStatus(dialog, result.message, "error");
    });
  };

  form.addEventListener("change", refresh);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const text = (name: string): string => {
      const value = data.get(name);
      return typeof value === "string" ? value : "";
    };
    const startsAt = deadlineFromLocalValue(text("startsAt"));
    const endsAt = deadlineFromLocalValue(text("endsAt"));
    if (startsAt == null || endsAt === undefined) {
      setStatus(dialog, t.badShowTime, "error");
      return;
    }
    if (endsAt !== null && endsAt < startsAt) {
      setStatus(dialog, t.badShowOrder, "error");
      return;
    }
    send(submit, {
      show: { venue: text("venue"), startsAt, endsAt, state: text("state") },
      shown: held() ? data.getAll("shown") : [],
    });
  });
  const remove = dialog.querySelector<HTMLButtonElement>("[data-show-remove]");
  remove?.addEventListener("click", () => send(remove, { show: null }));

  const reset = (): void => {
    resetCollectionForm(form);
    refresh();
  };
  dialog.addEventListener("close", reset);
  reset();
}
