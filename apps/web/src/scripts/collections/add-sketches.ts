/** コレクションに作品を足すダイアログ (#1526)。自分の作品を選ぶか、公開の作品の URL を貼る。 */

import { sendJson } from "../studios/studio-forms";
import { frameDialog } from "../ui/dialog-frame";

export function startAddSketches(main: HTMLElement): void {
  const dialog = main.querySelector<HTMLDialogElement>("[data-add-dialog]");
  const open = main.querySelector<HTMLButtonElement>("[data-add-open]");
  const form = dialog?.querySelector<HTMLFormElement>("[data-add-form]");
  const submit = form?.querySelector<HTMLButtonElement>("[data-add-submit]");
  const error = form?.querySelector<HTMLElement>("[data-add-error]");
  if (!dialog || !open || !form || !submit || !error) return;

  const chosen = () => {
    const data = new FormData(form);
    const reference = String(data.get("reference") ?? "").trim();
    return {
      sketches: data.getAll("sketch").map(String),
      ...(reference === "" ? {} : { reference }),
    };
  };
  const refresh = () => {
    const { sketches, reference } = chosen();
    submit.disabled = sketches.length === 0 && reference === undefined;
  };

  form.addEventListener("input", refresh);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void (async () => {
      submit.disabled = true;
      error.textContent = "";
      const result = await sendJson(
        `/api/collections/${main.dataset.userCollection ?? ""}/sketches`,
        "POST",
        chosen()
      );
      if (result.ok) {
        location.reload();
        return;
      }
      error.textContent = result.message;
      submit.disabled = false;
    })();
  });
  form
    .querySelector("[data-dialog-cancel]")
    ?.addEventListener("click", () => dialog.close());
  frameDialog(dialog);
  open.addEventListener("click", () => {
    form.reset();
    error.textContent = "";
    refresh();
    dialog.showModal();
  });
  open.disabled = false;
}
