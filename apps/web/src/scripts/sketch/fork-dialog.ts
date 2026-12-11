/**
 * フォーク・複製の確認 (Phase 4-3)。
 *
 * 押した瞬間に**自分の GitHub アカウントに Gist が 1 つでき、作品が 1 件増える**。
 * 作品を消す導線はまだ無いので取り消せない。何が起きるかを見せてから進む
 * (`AdoptPanel` と同じ作りで、`.app-dialog` の意匠を共有する)。
 *
 * 自分の作品からの派生だけは GitHub 上のフォークにならない (自分の Gist は自分で
 * fork できない — #44)。**そこは言葉を変える** — 「フォークした」と言いながら
 * GitHub 側にリンクが無いのは嘘になる。
 *
 * 公開範囲の断りをここに書くのは、**押した時点では選ばせないから**。作品は元の
 * 公開範囲を引き継ぐ (#165 からは作った後に変えられる)。黙って進めると「公開は
 * 明示的な選択でなければならない」(`normalizeVisibility`) が崩れる。
 *
 * ライセンスも選ばせない。派生も CC BY 4.0 で (ADR 0098)、そのことだけを言う。
 */

import "../../styles/dialog.css";
import { frameDialog } from "../ui/dialog-frame";

import {
  LICENSE_PLAIN,
  LICENSE_SCOPE_NOTE,
  LICENSE_SHORT_NAME,
} from "../../lib/sketches/license";

/** 派生できなかった理由 (`ForkError` がこの形を持つ)。 */
export interface ForkFailure {
  readonly message: string;
}

/** フォークを実行する。成功なら null、失敗なら理由を返す。 */
export type ForkRunner = () => Promise<ForkFailure | null>;

export interface ForkDialogOptions {
  /** 自分の作品からの派生か (GitHub 上のフォークにはならない)。 */
  readonly own: boolean;
  /** 元が公開作品か。引き継ぐ公開範囲を言うのに使う。 */
  readonly isPublic: boolean;
}

export class ForkDialog {
  readonly #dialog: HTMLDialogElement;
  readonly #proceed = document.createElement("button");
  readonly #error = document.createElement("p");
  readonly #run: ForkRunner;
  #busy = false;

  constructor(run: ForkRunner, options: ForkDialogOptions) {
    this.#run = run;
    this.#dialog = this.#build(options);
    document.body.appendChild(this.#dialog);
  }

  open(): void {
    this.#setError(null);
    this.#dialog.showModal();
  }

  /** 片付ける (公開範囲が変わって作り直すとき)。 */
  remove(): void {
    this.#dialog.remove();
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#proceed.disabled = busy;
    this.#proceed.textContent = busy ? "作成中…" : "派生させる";
  }

  /**
   * フォークを試す。
   *
   * 失敗してもダイアログは閉じない。閉じると何が起きたのか読む前に消える。
   */
  async #fork(): Promise<void> {
    // 通信の間に連打されても 2 本走らせない。**このエンドポイントは冪等ではない**ので、
    // 走らせた数だけ Gist と作品が増える。
    if (this.#busy) return;

    this.#setBusy(true);
    this.#setError(null);
    let failure: ForkFailure | null;
    try {
      failure = await this.#run();
    } finally {
      this.#setBusy(false);
    }
    if (failure === null) {
      this.#dialog.close();
      return;
    }
    this.#setError(failure.message);
  }

  #build(options: ForkDialogOptions): HTMLDialogElement {
    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog";
    dialog.id = "fork-dialog";

    const heading = document.createElement("h2");
    heading.textContent = "この作品から派生させる";

    const note = document.createElement("p");
    note.className = "app-note";
    note.textContent =
      "元の作品の最新の版から、あなたの作品として新しく作ります。" +
      (options.own
        ? "GitHub には新しい Gist ができます (自分の Gist は自分でフォークできないため、GitHub 上ではフォークになりません)。派生元は p5stage 側に記録されます。"
        : "GitHub にはあなたの Gist ができ、元の Gist からのフォークとして記録されます。") +
      `公開範囲は元の作品を引き継ぎ、この作品は${options.isPublic ? "公開" : "限定公開"}になります (作った後にスケッチのメニューから変えられます)。`;

    // ライセンスは選ばせない (ADR 0098)。何で出るかと、対象の断りだけを言う。
    const licenseNote = document.createElement("p");
    licenseNote.className = "app-note";
    licenseNote.id = "fork-license-note";
    licenseNote.textContent = `派生の作品も ${LICENSE_SHORT_NAME} (${LICENSE_PLAIN}) になります。元の作者のクレジットは作品ページと Gist の LICENSE に残ります。${LICENSE_SCOPE_NOTE}`;

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");
    this.#error.id = "fork-error";

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = "やめる";
    cancel.addEventListener("click", () => this.#dialog.close());

    this.#proceed.type = "button";
    this.#proceed.id = "fork-confirm";
    this.#proceed.className = "button button-primary app-dialog-proceed";
    this.#proceed.textContent = "派生させる";
    this.#proceed.addEventListener("click", () => void this.#fork());

    actions.appendChild(cancel);
    actions.appendChild(this.#proceed);

    dialog.appendChild(heading);
    dialog.appendChild(note);
    dialog.appendChild(licenseNote);
    dialog.appendChild(this.#error);
    dialog.appendChild(actions);
    frameDialog(dialog);
    return dialog;
  }
}
