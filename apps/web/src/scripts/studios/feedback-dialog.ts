/**
 * スタジオに出した行への感想のダイアログ (#535 / ADR 0120 決定 8)。
 *
 * 作品カードの「感想 N」(`button[data-feedback-open]`) を押すと、ページに 1 つだけ作る
 * ダイアログが開き、一覧を API から読む。ボタンが持つもの:
 *
 * - `data-collection-id` / `data-sketch-id` 出した行
 * - `data-sketch-title` ダイアログに出す作品の名前
 *
 * ボタンはページが「読める所属者」にだけ描く (`feedbackAccess`)。書けるか・各感想を消せるか・
 * 通報できるかは API が返す値に従う (判定はサーバの純関数が持つ)。書いた・消した後は一覧を
 * 読み直し、カードの件数を書き換える (処分中の感想は数えない — ページの件数と揃える)。
 *
 * 本文は `textContent` で入れる (テキストのまま。リンクにも Markdown にもしない)。
 */

import "../../styles/dialog.css";
import "../../styles/studio-feedback.css";

import {
  feedbackButtonLabel,
  FEEDBACK_HELD_NOTE,
  FEEDBACK_MAX_LENGTH,
  type FeedbackItem,
  type FeedbackList,
} from "../../lib/studios/feedback";
import { formatDateTime } from "../../lib/time/date-time";
import {
  FEEDBACK_REPORT_WORDING,
  feedbackReportSender,
  ReportDialog,
} from "../sketch/report-dialog";
import { askIrreversible } from "../ui/irreversible-confirm";
import { frameDialog } from "../ui/dialog-frame";

import { sendJson } from "./studio-forms";

interface FeedbackTarget {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly title: string;
  /** 開いたボタン。件数を書き換える。 */
  readonly opener: HTMLButtonElement;
}

/** 閉じたスタジオで書く欄の代わりに出す言葉。 */
const ARCHIVED_NOTE =
  "このスタジオは受付を閉じています。感想は読めますが、新しく書けません。";

class FeedbackDialog {
  readonly #dialog = document.createElement("dialog");
  readonly #target = document.createElement("p");
  readonly #list = document.createElement("ol");
  readonly #empty = document.createElement("p");
  readonly #form = document.createElement("div");
  readonly #archived = document.createElement("p");
  readonly #body = document.createElement("textarea");
  readonly #error = document.createElement("p");
  readonly #send = document.createElement("button");
  readonly #studioId: string;
  readonly #reports = new Map<string, ReportDialog>();
  #current: FeedbackTarget | null = null;
  #busy = false;

  constructor(studioId: string) {
    this.#studioId = studioId;
    this.#build();
    document.body.appendChild(this.#dialog);
  }

  open(target: FeedbackTarget): void {
    this.#current = target;
    this.#target.textContent = `「${target.title}」`;
    this.#list.replaceChildren();
    this.#empty.hidden = true;
    this.#form.hidden = true;
    // 書けないときは「送る」を出さない (読み終えるまでは出さない)。
    this.#send.hidden = true;
    this.#archived.hidden = true;
    this.#body.value = "";
    this.#error.textContent = "";
    this.#dialog.showModal();
    void this.#load();
  }

  #path(target: FeedbackTarget): string {
    return `/api/studios/${encodeURIComponent(this.#studioId)}/collections/${encodeURIComponent(target.collectionId)}/entries/${encodeURIComponent(target.sketchId)}/feedback`;
  }

  async #load(): Promise<void> {
    const target = this.#current;
    if (target === null) return;
    let list: FeedbackList;
    try {
      const response = await fetch(this.#path(target));
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          message?: unknown;
        };
        this.#error.textContent =
          typeof body.message === "string"
            ? body.message
            : "感想を読めませんでした";
        return;
      }
      list = (await response.json()) as FeedbackList;
    } catch {
      this.#error.textContent =
        "感想を読めませんでした。接続を確かめてください";
      return;
    }
    // 読んでいる間に別の作品のダイアログに切り替わっていたら描かない。
    if (this.#current !== target) return;
    this.#render(target, list);
  }

  #render(target: FeedbackTarget, list: FeedbackList): void {
    this.#list.replaceChildren(...list.items.map((item) => this.#item(item)));
    this.#empty.hidden = list.items.length > 0;
    this.#form.hidden = !list.canWrite;
    this.#send.hidden = !list.canWrite;
    this.#archived.hidden = list.canWrite;
    const count = list.items.filter((item) => !item.held).length;
    target.opener.textContent = feedbackButtonLabel(count);
    target.opener.dataset.feedbackCount = String(count);
  }

  #item(item: FeedbackItem): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "studio-feedback-item";
    li.dataset.feedbackItem = "";
    li.dataset.feedbackId = item.id;

    const head = document.createElement("div");
    head.className = "studio-feedback-head";
    const author = document.createElement("span");
    author.className = "studio-feedback-author";
    author.textContent = item.authorLabel;
    const time = document.createElement("time");
    time.dateTime = new Date(item.createdAt).toISOString();
    time.textContent = formatDateTime(
      item.createdAt,
      Intl.DateTimeFormat().resolvedOptions().timeZone
    );
    head.appendChild(author);
    head.appendChild(time);
    if (item.revisionPath !== null) {
      const revision = document.createElement("a");
      revision.href = item.revisionPath;
      revision.textContent = "書いた時点の版";
      revision.dataset.feedbackRevision = "";
      head.appendChild(revision);
    }
    li.appendChild(head);

    const body = document.createElement("p");
    body.className = "studio-feedback-body";
    body.dataset.feedbackBody = "";
    body.textContent = item.body;
    li.appendChild(body);

    if (item.held) {
      const held = document.createElement("p");
      held.className = "studio-feedback-held";
      held.dataset.feedbackHeld = "";
      held.textContent = FEEDBACK_HELD_NOTE;
      li.appendChild(held);
    }

    if (item.deletable || item.reportable) {
      const actions = document.createElement("div");
      actions.className = "studio-feedback-actions";
      if (item.deletable) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "button button-dense";
        remove.textContent = "消す";
        remove.dataset.feedbackDelete = "";
        remove.addEventListener("click", () => {
          void this.#delete(item);
        });
        actions.appendChild(remove);
      }
      if (item.reportable) {
        const report = document.createElement("button");
        report.type = "button";
        report.className = "button button-dense";
        report.textContent = "通報";
        report.dataset.feedbackReport = "";
        report.addEventListener("click", () => {
          let dialog = this.#reports.get(item.id);
          if (dialog === undefined) {
            dialog = new ReportDialog(
              feedbackReportSender(this.#studioId, item.id),
              FEEDBACK_REPORT_WORDING
            );
            this.#reports.set(item.id, dialog);
          }
          dialog.open();
        });
        actions.appendChild(report);
      }
      li.appendChild(actions);
    }
    return li;
  }

  async #delete(item: FeedbackItem): Promise<void> {
    if (this.#busy) return;
    // 他人の感想を消すのは主催の操作。取り消せないので確かめる。自分の感想も同じく確かめる。
    const confirmed = await askIrreversible({
      title: item.own ? "自分の感想を消しますか" : "この感想を消しますか",
      body: item.own
        ? "消した感想は戻せません。"
        : `${item.authorLabel} の感想を消します。消した感想は戻せません。書いた人に知らせは届きません。`,
      confirmLabel: "消す",
      danger: true,
    });
    if (!confirmed) return;
    this.#busy = true;
    const result = await sendJson(
      `/api/studios/${encodeURIComponent(this.#studioId)}/feedback/${encodeURIComponent(item.id)}`,
      "DELETE"
    );
    this.#busy = false;
    if (!result.ok) {
      this.#error.textContent = result.message;
      return;
    }
    await this.#load();
  }

  async #submit(): Promise<void> {
    const target = this.#current;
    if (target === null || this.#busy) return;
    const body = this.#body.value.trim();
    if (body === "") {
      this.#error.textContent = "感想を書いてください";
      return;
    }
    this.#busy = true;
    this.#send.disabled = true;
    this.#error.textContent = "";
    const result = await sendJson(this.#path(target), "POST", { body });
    this.#busy = false;
    this.#send.disabled = false;
    if (!result.ok) {
      this.#error.textContent = result.message;
      return;
    }
    this.#body.value = "";
    await this.#load();
  }

  #build(): void {
    const dialog = this.#dialog;
    dialog.className = "app-dialog studio-feedback-dialog";
    dialog.id = "studio-feedback-dialog";
    dialog.dataset.feedbackDialog = "";
    dialog.setAttribute("aria-labelledby", "studio-feedback-heading");
    dialog.addEventListener("cancel", (event) => {
      if (this.#busy) event.preventDefault();
    });

    const heading = document.createElement("h2");
    heading.id = "studio-feedback-heading";
    heading.textContent = "感想";
    this.#target.className = "app-note";

    const lead = document.createElement("p");
    lead.className = "app-note";
    lead.textContent =
      "感想はこのスタジオの所属者だけが読めます。書いた時点の作品の版を一緒に記録します。";

    this.#list.className = "studio-feedback-list";
    this.#list.dataset.feedbackList = "";
    this.#empty.className = "studio-feedback-empty";
    this.#empty.textContent = "まだ感想はありません。";
    this.#empty.dataset.feedbackEmpty = "";

    this.#archived.className = "app-note";
    this.#archived.textContent = ARCHIVED_NOTE;
    this.#archived.dataset.feedbackArchived = "";

    this.#body.name = "feedback";
    this.#body.className = "field";
    this.#body.maxLength = FEEDBACK_MAX_LENGTH;
    this.#body.rows = 4;
    this.#body.dataset.feedbackInput = "";
    const field = document.createElement("label");
    field.className = "app-field";
    field.appendChild(
      document.createTextNode(
        `感想を書く (${String(FEEDBACK_MAX_LENGTH)} 文字まで)`
      )
    );
    field.appendChild(this.#body);
    this.#form.appendChild(field);

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "button";
    close.textContent = "閉じる";
    close.addEventListener("click", () => {
      if (!this.#busy) dialog.close();
    });
    this.#send.type = "button";
    this.#send.className = "button button-primary app-dialog-proceed";
    this.#send.textContent = "送る";
    this.#send.dataset.feedbackSend = "";
    this.#send.addEventListener("click", () => void this.#submit());
    actions.appendChild(close);
    actions.appendChild(this.#send);

    for (const node of [
      heading,
      this.#target,
      lead,
      this.#list,
      this.#empty,
      this.#archived,
      this.#form,
      this.#error,
      actions,
    ]) {
      dialog.appendChild(node);
    }
    frameDialog(dialog);
  }
}

/** ページの「感想」ボタンを動かす。ダイアログは最初に押されたときに作る。 */
export function startFeedbackButtons(
  root: HTMLElement,
  studioId: string
): void {
  let dialog: FeedbackDialog | null = null;
  for (const opener of root.querySelectorAll<HTMLButtonElement>(
    "button[data-feedback-open]"
  )) {
    const collectionId = opener.dataset.collectionId ?? "";
    const sketchId = opener.dataset.sketchId ?? "";
    if (collectionId === "" || sketchId === "") continue;
    opener.addEventListener("click", () => {
      dialog ??= new FeedbackDialog(studioId);
      dialog.open({
        collectionId,
        sketchId,
        title: opener.dataset.sketchTitle ?? "",
        opener,
      });
    });
    opener.disabled = false;
  }
}
