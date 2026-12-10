/**
 * 作品の通報 (#451 / ADR 0085 の決定 1)。
 *
 * 作品についてのドロワーの終わりにある「この作品を通報」から開く。ログインしていて
 * 作者でない人にだけ出す (`SketchActions`)。理由を 6 つから選び、言葉は任意で添える。
 * 送ったら礼を出して閉じられるようにし、外れたかどうかは知らせない。
 */

import "../../styles/dialog.css";
import { frameDialog } from "../ui/dialog-frame";

import {
  REPORT_NOTE_MAX_LENGTH,
  REPORT_REASONS,
  type ReportReason,
} from "../../lib/moderation/report";

/** 通報を送る。成功なら null、失敗なら利用者に見せる理由を返す。 */
export type ReportSender = (
  reason: ReportReason,
  note: string
) => Promise<string | null>;

/** `/api/sketches/:id/report` に送る。 */
export function reportSender(sketchId: string): ReportSender {
  return async (reason, note) => {
    let response: Response;
    try {
      response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/report`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason, note }),
        }
      );
    } catch {
      return "通報を送れませんでした。通信を確かめて、もう一度お試しください";
    }
    if (response.ok) return null;
    try {
      const body = (await response.json()) as { message?: unknown };
      if (typeof body.message === "string") return body.message;
    } catch {
      // 本文が読めなければ、決まった言葉を出す。
    }
    return "通報を送れませんでした";
  };
}

export class ReportDialog {
  readonly #dialog: HTMLDialogElement;
  readonly #form = document.createElement("div");
  readonly #done = document.createElement("p");
  readonly #note = document.createElement("textarea");
  readonly #error = document.createElement("p");
  readonly #send = document.createElement("button");
  readonly #cancel = document.createElement("button");
  readonly #sender: ReportSender;
  #busy = false;

  constructor(send: ReportSender) {
    this.#sender = send;
    this.#dialog = this.#build();
    document.body.appendChild(this.#dialog);
  }

  open(): void {
    this.#reset();
    this.#dialog.showModal();
  }

  #reason(): ReportReason | null {
    const checked = this.#dialog.querySelector<HTMLInputElement>(
      'input[name="report-reason"]:checked'
    );
    const value = checked?.value;
    return (
      REPORT_REASONS.find((reason) => reason.value === value)?.value ?? null
    );
  }

  #reset(): void {
    for (const input of this.#dialog.querySelectorAll<HTMLInputElement>(
      'input[name="report-reason"]'
    )) {
      input.checked = false;
    }
    this.#note.value = "";
    this.#error.textContent = "";
    this.#form.hidden = false;
    this.#done.hidden = true;
    this.#send.hidden = false;
    this.#send.disabled = true;
    this.#cancel.textContent = "やめる";
  }

  async #submit(): Promise<void> {
    const reason = this.#reason();
    if (this.#busy || reason === null) return;
    this.#busy = true;
    this.#send.disabled = true;
    this.#send.textContent = "送っています…";
    this.#error.textContent = "";
    let failure: string | null;
    try {
      failure = await this.#sender(reason, this.#note.value);
    } finally {
      this.#busy = false;
      this.#send.textContent = "通報する";
    }
    if (failure !== null) {
      this.#error.textContent = failure;
      this.#send.disabled = false;
      return;
    }
    // 送れた。入力を隠して礼を出す (閉じるのは本人に任せる — 何が起きたか読めるように)。
    this.#form.hidden = true;
    this.#done.hidden = false;
    this.#send.hidden = true;
    this.#cancel.textContent = "閉じる";
  }

  #build(): HTMLDialogElement {
    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog";
    dialog.id = "report-dialog";

    const heading = document.createElement("h2");
    heading.textContent = "この作品を通報する";

    const lead = document.createElement("p");
    lead.className = "app-note";
    lead.textContent =
      "利用規約に反すると思う作品を運営に知らせます。作者には、誰が通報したかは伝わりません。";

    const reasons = document.createElement("fieldset");
    reasons.className = "app-field report-reasons";
    const legend = document.createElement("legend");
    legend.textContent = "理由";
    reasons.appendChild(legend);
    for (const reason of REPORT_REASONS) {
      const label = document.createElement("label");
      label.className = "report-reason";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "report-reason";
      input.value = reason.value;
      input.addEventListener("change", () => {
        this.#send.disabled = this.#busy;
      });
      label.appendChild(input);
      label.appendChild(document.createTextNode(reason.label));
      reasons.appendChild(label);
    }

    const noteLabel = document.createElement("label");
    noteLabel.className = "app-field";
    noteLabel.textContent = "運営への言葉 (任意)";
    this.#note.id = "report-note";
    this.#note.className = "field";
    this.#note.maxLength = REPORT_NOTE_MAX_LENGTH;
    this.#note.rows = 3;
    this.#note.placeholder = "どこが問題か、分かる範囲で";
    noteLabel.appendChild(this.#note);

    this.#form.appendChild(lead);
    this.#form.appendChild(reasons);
    this.#form.appendChild(noteLabel);

    this.#done.className = "app-note";
    this.#done.id = "report-done";
    this.#done.textContent =
      "通報を受け付けました。運営が確認します。お知らせいただきありがとうございます。";
    this.#done.hidden = true;

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");
    this.#error.id = "report-error";

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    this.#cancel.type = "button";
    this.#cancel.className = "button";
    this.#cancel.textContent = "やめる";
    this.#cancel.addEventListener("click", () => this.#dialog.close());

    this.#send.type = "button";
    this.#send.id = "report-confirm";
    this.#send.className = "button button-primary app-dialog-proceed";
    this.#send.textContent = "通報する";
    this.#send.disabled = true;
    this.#send.addEventListener("click", () => void this.#submit());

    actions.appendChild(this.#cancel);
    actions.appendChild(this.#send);

    dialog.appendChild(heading);
    dialog.appendChild(this.#form);
    dialog.appendChild(this.#done);
    dialog.appendChild(this.#error);
    dialog.appendChild(actions);
    frameDialog(dialog);
    return dialog;
  }
}
