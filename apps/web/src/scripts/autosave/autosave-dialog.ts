/**
 * 変えたら自動で保存するダイアログの閉じ方 (#1486 / ADR 1461)。
 *
 * 「閉じる」と Escape は、残りを送ってから閉じる。保存できていないものがあれば確かめ、答えが
 * 「捨てる」でなければ開いたままにする (黙って閉じると、保存できたように見える)。
 */

import { autosaveMessages } from "../../lib/i18n/autosave";
import { askConfirm } from "../ui/confirm-dialog";
import { pageLocale } from "../ui/page-locale";

import type { AutoSaver } from "./auto-saver";

const t = autosaveMessages(pageLocale());

export interface AutoSaveDialogOptions {
  /** 閉じた後。`changed` は、保存したか捨てたかで、開いたときと違う所があるか。 */
  readonly closed: (changed: boolean) => void;
}

/** `[data-dialog-close]` のボタンと Escape を受け持つ。 */
export function startAutoSaveDialog(
  dialog: HTMLDialogElement,
  saver: AutoSaver,
  { closed }: AutoSaveDialogOptions
): void {
  let closing = false;
  let discarded = false;

  /** 残りを送り切ったか。 */
  const settle = async (): Promise<boolean> => {
    saver.commit();
    await saver.flush();
    return saver.state.status === "saved";
  };

  const leave = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      if (!(await settle())) {
        const discard = await askConfirm({
          title: t.discardAsk,
          body: t.discardNote,
          confirmLabel: t.discard,
          danger: true,
        });
        if (!discard) return;
        discarded = true;
        saver.stop();
      }
      dialog.close();
    } finally {
      closing = false;
    }
  };

  for (const button of dialog.querySelectorAll("[data-dialog-close]")) {
    button.addEventListener("click", () => void leave());
  }
  dialog.addEventListener("cancel", (event) => {
    // 中の部品 (ファイルを選ぶ欄など) の cancel は伝わってくるので、除く。
    if (event.target !== dialog) return;
    event.preventDefault();
    void leave();
  });
  dialog.addEventListener("close", () => {
    void (async () => {
      // Escape を続けて押すと、ブラウザは問わずに閉じる。残りはここで送る。
      if (!discarded) await settle();
      const { state } = saver;
      const changed =
        discarded || state.status !== "saved" || state.at !== null;
      discarded = false;
      closed(changed);
    })();
  });
}
