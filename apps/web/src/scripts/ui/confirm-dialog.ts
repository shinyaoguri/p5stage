/**
 * 取り消せない操作や、確かめてから進めたい操作の問い (#471、ADR 0064 追記)。
 *
 * ネイティブの `confirm` / `alert` の代わり。あちらは墨の面にならず、危険の色も
 * 「削除する」のような動詞の答えも出せない (OK / キャンセルになる)。サイトでは使わない
 * (eslint の `no-restricted-globals` が縛る)。
 *
 * - 枠と十字は他のダイアログと同じ `frameDialog` (開く動きはメニューの半分の長さ)
 * - 答えは右寄せの [やめる][主]。危険な問いは主を珊瑚の枠と文字にし、塗らない
 *   (`.button-danger`)。最初のフォーカスは「やめる」に置く (Enter の勢いで消さない)
 * - 「やめる」と Escape は false、主は true で答える
 * - `run` を渡すと、主を押した後も開いたまま実行する。失敗の文言が返ればダイアログの中に
 *   出して開いたまま (やり直すか、やめるかを選べる)、成功なら閉じて true。失敗を
 *   `alert` で別に知らせなくてよい
 */

import { siteMessages } from "../../lib/i18n/site";
import "../../styles/dialog.css";
import { frameDialog } from "./dialog-frame";
import { pageLocale } from "./page-locale";

const t = siteMessages(pageLocale());

export interface ConfirmOptions {
  /** 見出し。何をするかを短く言う (例: 「作品を削除しますか」)。 */
  readonly title: string;
  /** 本文。何が起きて何が残るか。配列なら段落ごとに分ける。 */
  readonly body: string | readonly string[];
  /** 本文の後に並べる箇条 (何が起きるか・何が残るか)。 */
  readonly points?: readonly string[];
  /** 箇条の後に見せるコード。長ければ欄の中を流す。 */
  readonly code?: string;
  /** 主の答え。動詞で言う (例: 「削除する」)。 */
  readonly confirmLabel: string;
  /** 主でない答え。既定は「やめる」。 */
  readonly cancelLabel?: string;
  /** 取り消せない操作か。主を珊瑚にし、最初のフォーカスを「やめる」に置く。 */
  readonly danger?: boolean;
  /**
   * 主を押した後に開いたまま行う処理。成功なら null、失敗なら見せる文言を返す。
   * 投げた場合は一般的な文言を出す。
   */
  readonly run?: () => Promise<string | null>;
}

let sequence = 0;

/** 問いを出し、答え (主なら true) を返す。閉じたらダイアログは DOM から外れる。 */
export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  const id = `confirm-dialog-${++sequence}`;
  const dialog = document.createElement("dialog");
  dialog.className = "app-dialog confirm-dialog";
  dialog.setAttribute("aria-labelledby", `${id}-title`);
  if (options.danger === true) dialog.dataset.danger = "";

  const heading = document.createElement("h2");
  heading.id = `${id}-title`;
  heading.textContent = options.title;
  dialog.appendChild(heading);

  const paragraphs =
    typeof options.body === "string" ? [options.body] : options.body;
  for (const text of paragraphs) {
    const paragraph = document.createElement("p");
    paragraph.className = "confirm-dialog-body";
    paragraph.textContent = text;
    dialog.appendChild(paragraph);
  }

  if (options.points !== undefined && options.points.length > 0) {
    const list = document.createElement("ul");
    list.className = "confirm-dialog-points";
    for (const text of options.points) {
      const item = document.createElement("li");
      item.textContent = text;
      list.appendChild(item);
    }
    dialog.appendChild(list);
  }

  if (options.code !== undefined) {
    const code = document.createElement("pre");
    code.className = "confirm-dialog-code";
    code.tabIndex = 0;
    code.textContent = options.code;
    dialog.appendChild(code);
  }

  const error = document.createElement("p");
  error.className = "app-dialog-error";
  error.setAttribute("role", "alert");
  dialog.appendChild(error);

  const actions = document.createElement("div");
  actions.className = "app-dialog-actions";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "button";
  cancel.textContent = options.cancelLabel ?? t.cancel;

  const proceed = document.createElement("button");
  proceed.type = "button";
  proceed.className =
    options.danger === true
      ? "button button-danger app-dialog-proceed"
      : "button button-primary app-dialog-proceed";
  proceed.textContent = options.confirmLabel;

  // `showModal()` は `autofocus` の付いた要素へフォーカスを置く。
  (options.danger === true ? cancel : proceed).autofocus = true;

  actions.appendChild(cancel);
  actions.appendChild(proceed);
  dialog.appendChild(actions);

  return new Promise<boolean>((resolve) => {
    let running = false;
    let settled = false;

    const settle = (answer: boolean): void => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      release();
      dialog.remove();
      resolve(answer);
    };

    const setBusy = (busy: boolean): void => {
      running = busy;
      cancel.disabled = busy;
      proceed.disabled = busy;
      dialog.toggleAttribute("aria-busy", busy);
    };

    cancel.addEventListener("click", () => settle(false));

    // 実行中は Escape で閉じさせない (閉じても処理は止まらず、答えが食い違う)。
    dialog.addEventListener("cancel", (event) => {
      if (running) event.preventDefault();
    });

    dialog.addEventListener("close", () => {
      // 実行中に閉じられた (ブラウザが Escape を通した) ときは、処理の結果で答える。
      if (!running) settle(false);
    });

    proceed.addEventListener("click", () => {
      const run = options.run;
      if (run === undefined) {
        settle(true);
        return;
      }
      error.textContent = "";
      setBusy(true);
      run().then(
        (message) => finish(message),
        () => finish(t.actionFailed)
      );
    });

    const finish = (message: string | null): void => {
      setBusy(false);
      if (message === null) {
        settle(true);
        return;
      }
      if (!dialog.open) {
        settle(false);
        return;
      }
      error.textContent = message;
      proceed.focus();
    };

    document.body.appendChild(dialog);
    const release = frameDialog(dialog);
    dialog.showModal();
  });
}
