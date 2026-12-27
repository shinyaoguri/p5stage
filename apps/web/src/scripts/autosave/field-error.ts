/**
 * 受け取れない値の理由を、欄のすぐ下に出す (#1463 / ADR 1461 決定 5)。直したら消す。
 */

type Field = HTMLInputElement | HTMLTextAreaElement;

const notes = new WeakMap<Field, HTMLElement>();
let count = 0;

/** `message` が null なら、出ている理由を消す。 */
export function setFieldError(field: Field, message: string | null): void {
  const shown = notes.get(field);
  if (message === null) {
    shown?.remove();
    notes.delete(field);
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-describedby");
    return;
  }
  if (shown !== undefined) {
    shown.textContent = message;
    return;
  }
  const note = document.createElement("small");
  count += 1;
  note.id = `field-error-${count}`;
  note.className = "field-error";
  note.textContent = message;
  field.insertAdjacentElement("afterend", note);
  notes.set(field, note);
  field.setAttribute("aria-invalid", "true");
  field.setAttribute("aria-describedby", note.id);
}
