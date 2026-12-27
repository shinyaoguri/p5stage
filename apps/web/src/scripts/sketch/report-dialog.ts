/**
 * 作品・スタジオ・感想の通報 (#451 / #529 / #535 / ADR 0085 の決定 1)。
 *
 * 作品は帯の「情報」の終わりにある「この作品を通報」から開く。ログインしていて
 * 作者でない人にだけ出す (`SketchActions`)。スタジオはページの終わりの「このスタジオを
 * 通報」から開く (ログインしていて主催でない人にだけ)。感想 (#535) はスタジオの感想の
 * ダイアログの各感想の「通報」から開く (読める所属者のうち書いた本人以外)。理由を 6 つから選び、言葉は任意で
 * 添える。送ったら礼を出して閉じられるようにし、外れたかどうかは知らせない。
 */

import { sketchMessages } from "../../lib/i18n/sketch";
import "../../styles/dialog.css";
import { apiMessage, pageLocale } from "../ui/page-locale";
import { frameDialog } from "../ui/dialog-frame";

import {
  REPORT_NOTE_MAX_LENGTH,
  REPORT_REASONS,
  reportReasonLabel,
  type ReportReason,
} from "../../lib/moderation/report";

const t = sketchMessages(pageLocale());

/** 通報を送る。成功なら null、失敗なら利用者に見せる理由を返す。 */
export type ReportSender = (
  reason: ReportReason,
  note: string
) => Promise<string | null>;

/** `/api/sketches/:id/report` に送る。 */
export function reportSender(sketchId: string): ReportSender {
  return sendTo(`/api/sketches/${encodeURIComponent(sketchId)}/report`);
}

/** `/api/studios/:id/report` に送る (#529)。 */
export function studioReportSender(studioId: string): ReportSender {
  return sendTo(`/api/studios/${encodeURIComponent(studioId)}/report`);
}

/** `/api/studios/:id/feedback/:feedbackId/report` に送る (#535 / ADR 0120)。 */
export function feedbackReportSender(
  studioId: string,
  feedbackId: string
): ReportSender {
  return sendTo(
    `/api/studios/${encodeURIComponent(studioId)}/feedback/${encodeURIComponent(feedbackId)}/report`
  );
}

/** `/api/collections/:id/report` に送る (#1540)。 */
export function collectionReportSender(collectionId: string): ReportSender {
  return sendTo(`/api/collections/${encodeURIComponent(collectionId)}/report`);
}

function sendTo(path: string): ReportSender {
  return async (reason, note) => {
    let response: Response;
    try {
      response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, note }),
      });
    } catch {
      return t.reportFailed;
    }
    if (response.ok) return null;
    const body: unknown = await response.json().catch(() => null);
    return apiMessage(body) ?? t.reportFailed;
  };
}

/** ダイアログの見出しと前置き。何を通報するかで言葉を変える。 */
export interface ReportWording {
  readonly heading: string;
  readonly lead: string;
}

/** 作品の通報の言葉 (既定)。 */
export const SKETCH_REPORT_WORDING: ReportWording = {
  heading: t.reportTitle,
  lead: t.reportLead,
};

/** スタジオの通報の言葉 (#529)。対象はスタジオ全体で、どこが問題かは言葉に書いてもらう。 */
export const STUDIO_REPORT_WORDING: ReportWording = {
  heading: t.reportStudio,
  lead: t.reportStudioLead,
};

/** 感想の通報の言葉 (#535)。主催は消せるが、繰り返す相手を運営に知らせるために通報もできる。 */
export const FEEDBACK_REPORT_WORDING: ReportWording = {
  heading: t.reportFeedback,
  lead: t.reportFeedbackLead,
};

/** 個人のコレクションの通報の言葉 (#1540)。 */
export const COLLECTION_REPORT_WORDING: ReportWording = {
  heading: t.reportCollection,
  lead: t.reportCollectionLead,
};

export class ReportDialog {
  readonly #dialog: HTMLDialogElement;
  readonly #form = document.createElement("div");
  readonly #done = document.createElement("p");
  readonly #note = document.createElement("textarea");
  readonly #error = document.createElement("p");
  readonly #send = document.createElement("button");
  readonly #cancel = document.createElement("button");
  readonly #sender: ReportSender;
  readonly #wording: ReportWording;
  #busy = false;

  constructor(
    send: ReportSender,
    wording: ReportWording = SKETCH_REPORT_WORDING
  ) {
    this.#sender = send;
    this.#wording = wording;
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
    return REPORT_REASONS.find((reason) => reason === checked?.value) ?? null;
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
    this.#cancel.textContent = t.cancel;
  }

  async #submit(): Promise<void> {
    const reason = this.#reason();
    if (this.#busy || reason === null) return;
    this.#busy = true;
    this.#send.disabled = true;
    this.#send.textContent = t.reportSending;
    this.#error.textContent = "";
    let failure: string | null;
    try {
      failure = await this.#sender(reason, this.#note.value);
    } finally {
      this.#busy = false;
      this.#send.textContent = t.reportSend;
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
    this.#cancel.textContent = t.close;
  }

  #build(): HTMLDialogElement {
    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog";
    dialog.id = "report-dialog";

    const heading = document.createElement("h2");
    heading.textContent = this.#wording.heading;

    const lead = document.createElement("p");
    lead.className = "app-note";
    lead.textContent = this.#wording.lead;

    const reasons = document.createElement("fieldset");
    reasons.className = "app-field report-reasons";
    const legend = document.createElement("legend");
    legend.textContent = t.reportReason;
    reasons.appendChild(legend);
    for (const reason of REPORT_REASONS) {
      const label = document.createElement("label");
      label.className = "report-reason";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "report-reason";
      input.value = reason;
      input.addEventListener("change", () => {
        this.#send.disabled = this.#busy;
      });
      label.appendChild(input);
      label.appendChild(
        document.createTextNode(reportReasonLabel(reason, pageLocale()))
      );
      reasons.appendChild(label);
    }

    const noteLabel = document.createElement("label");
    noteLabel.className = "app-field";
    noteLabel.textContent = t.reportNote;
    this.#note.id = "report-note";
    this.#note.className = "field";
    this.#note.maxLength = REPORT_NOTE_MAX_LENGTH;
    this.#note.rows = 3;
    this.#note.placeholder = t.reportNoteHint;
    noteLabel.appendChild(this.#note);

    this.#form.appendChild(lead);
    this.#form.appendChild(reasons);
    this.#form.appendChild(noteLabel);

    this.#done.className = "app-note";
    this.#done.id = "report-done";
    this.#done.textContent = t.reportDone;
    this.#done.hidden = true;

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");
    this.#error.id = "report-error";

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    this.#cancel.type = "button";
    this.#cancel.className = "button";
    this.#cancel.textContent = t.cancel;
    this.#cancel.addEventListener("click", () => this.#dialog.close());

    this.#send.type = "button";
    this.#send.id = "report-confirm";
    this.#send.className = "button button-primary app-dialog-proceed";
    this.#send.textContent = t.reportSend;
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
