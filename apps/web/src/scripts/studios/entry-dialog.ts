/**
 * スタジオのページの「作品を出す」/「ピックを置く」のダイアログ (#397 / ADR 0086)。
 *
 * エディタの出すダイアログ (`submit-dialog.ts`、#277 / ADR 0059) と同じ部品で組む。
 * あちらは「この作品をどのコレクションへ」、こちらは「このコレクションへどの作品を」を選ぶ。
 * 候補ごとの状態 (提出済み / 新しい保存があります / 種類が違う)・案内 (URL を知る人に
 * 見えるスタジオ・主催のピック・締切後) と送るボタンの文言は、どちらも同じ関数で決める
 * (`lib/studios/submit-target.ts`)。
 *
 * 候補は保存済みの自分の作品 (ページが描くときに引いて `data-entry-sketches` に置く)。
 * 主催はさらに誰かの作品の URL を貼って置け、限定公開の作品ならコードを隠せる
 * (#273 / ADR 0055。エディタからは置かない — ADR 0059 の決定 3)。
 *
 * 出せたらページを読み直す (並びと印はサーバが描く)。失敗はダイアログの中で言い、閉じない。
 */

import "../../styles/dialog.css";
import "../../styles/studio-submit.css";
import { pageLocale } from "../ui/page-locale";
import { askConfirm } from "../ui/confirm-dialog";
import { frameDialog } from "../ui/dialog-frame";

import { publicOnlyBlocks } from "../../lib/studios/access";
import type { Visibility } from "../../lib/sketches/sketch";
import type { EntryKind } from "../../lib/studios/studio";
import {
  submitAction,
  limitNote,
  submitActionLabel,
  submitStateNote,
  type SubmitTargetState,
} from "../../lib/studios/submit-target";
import { confirmTerms } from "../legal/terms-dialog";
import { retryAfterTerms } from "../legal/terms-required";

import {
  PUBLIC_IN_HOSTS_ONLY_CONFIRM,
  sendJson,
  termsVersionOf,
} from "./studio-forms";
import { EXPOSURE_NOTE, PICK_NOTE } from "./submit-dialog";
import { GIST_CLONE_SUBMIT_NOTICE } from "../../lib/studios/gist-clone";
import { SHARE_WORK_SUBMIT_NOTICE } from "../../lib/studios/share-work";

/** 公開作品だけのコレクションで、限定公開の作品を公開に切り替える場所の案内 (#532)。 */
const PUBLIC_ONLY_NOTE =
  "このコレクションは公開作品だけを受け付けます。限定公開の作品は、エディタか作品のページで公開に切り替えると出せます。";

/** 候補にする自分の作品 (保存済み)。 */
export interface EntrySketch {
  readonly id: string;
  readonly title: string;
  readonly visibility: Visibility;
}

/** 開く先のコレクション。 */
export interface EntryTarget {
  readonly collectionId: string;
  readonly title: string;
  readonly hostsOnly: boolean;
  /** 今出すと締切後になるか。 */
  readonly pastDeadline: boolean;
  /** 1 人が出せる作品の数の上限 (#531)。null は無制限。 */
  readonly entryLimit: number | null;
  /** 自分の数が上限に達しているか。達していれば、まだ出していない作品は選ばせない。 */
  readonly limitReached: boolean;
  /** 公開作品だけを受け付けるか (#532)。メンバーには限定公開の作品を選ばせない。 */
  readonly publicOnly: boolean;
  /** 作業中を見せ合うか (#859)。メンバーとして出すときに告知する。 */
  readonly shareWork: boolean;
  /** 自分の作品のうち、このコレクションに置かれているものの状態 (無ければ `none`)。 */
  readonly states: Readonly<Record<string, SubmitTargetState>>;
  /**
   * 自分の作品のうち、コードを隠して置いてあるもの (#273)。置き直すときに「コードを隠す」を
   * 付けたままにする (外れたまま送ると、隠していたコードが見えるようになる)。
   */
  readonly hiddenCode: readonly string[];
}

export interface StudioEntryDialogOptions {
  readonly studioId: string;
  /** 見ている人が出すと何として置かれるか (主催ならピック)。 */
  readonly kind: EntryKind;
  /** URL を知る人に見えるスタジオか。 */
  readonly unlisted: boolean;
  /** 主催が作品の Gist をまとめて取得できるスタジオか (#446 / ADR 0087)。 */
  readonly gistClone: boolean;
  readonly sketches: readonly EntrySketch[];
  /** URL を貼る欄の見本に使うオリジン。 */
  readonly origin: string;
}

/** 締切を過ぎたコレクションの知らせ。エディタの候補の添え書きと同じ言葉。 */
const PAST_DEADLINE_NOTE = "締切を過ぎています。出すと締切後の印が付きます。";

/** 主催だけのコレクションにメンバーが出すときの知らせ。 */
const HOSTS_ONLY_NOTE =
  "このコレクションに出した作品は主催だけが見ます。メンバーには見えません。";

export class StudioEntryDialog {
  readonly #options: StudioEntryDialogOptions;
  readonly #byId: ReadonlyMap<string, EntrySketch>;
  readonly #dialog = document.createElement("dialog");
  readonly #heading = document.createElement("h2");
  readonly #target = document.createElement("p");
  readonly #notes = document.createElement("div");
  readonly #list = document.createElement("div");
  readonly #reference = document.createElement("input");
  readonly #hideCode = document.createElement("input");
  readonly #hostFields = document.createElement("div");
  readonly #error = document.createElement("p");
  readonly #proceed = document.createElement("button");
  readonly #cancel = document.createElement("button");
  #current: EntryTarget | null = null;
  /** 「コードを隠す」を前の置き方に合わせた作品 (選び直したときだけ合わせ直す)。 */
  #hideCodeFor: string | null = null;
  #busy = false;

  constructor(options: StudioEntryDialogOptions) {
    this.#options = options;
    this.#byId = new Map(options.sketches.map((sketch) => [sketch.id, sketch]));
    this.#build();
    document.body.appendChild(this.#dialog);
  }

  /** そのコレクションへ出すダイアログを開く。 */
  open(target: EntryTarget): void {
    this.#current = target;
    this.#setError(null);
    this.#reference.value = "";
    this.#hideCode.checked = false;
    this.#hideCodeFor = null;
    this.#target.textContent = `「${target.title}」へ`;
    this.#renderNotes(target);
    this.#renderList(target);
    this.#renderChosen();
    if (!this.#dialog.open) this.#dialog.showModal();
  }

  get element(): HTMLDialogElement {
    return this.#dialog;
  }

  #build(): void {
    const pick = this.#options.kind === "pick";
    const dialog = this.#dialog;
    dialog.className = "app-dialog studio-submit-dialog";
    dialog.id = "studio-entry-dialog";
    dialog.setAttribute("aria-labelledby", "studio-entry-heading");
    // 送っている間は閉じさせない (Escape も)。閉じて別のコレクションで開き直すと、
    // 送り終えたときの後始末が開き直した中身に掛かる。
    dialog.addEventListener("cancel", (event) => {
      if (this.#busy) event.preventDefault();
    });

    this.#heading.id = "studio-entry-heading";
    this.#heading.textContent = pick ? "ピックを置く" : "作品を出す";
    this.#target.className = "app-note studio-submit-target";
    this.#target.id = "studio-entry-target";

    this.#notes.className = "studio-submit-notes";
    this.#notes.id = "studio-entry-notes";

    this.#list.className = "studio-submit-list";
    this.#list.id = "studio-entry-list";
    this.#list.addEventListener("change", () => this.#renderChosen());

    this.#hostFields.className = "studio-submit-host";
    if (pick) {
      this.#reference.name = "reference";
      this.#reference.id = "studio-entry-reference";
      this.#reference.className = "field";
      this.#reference.inputMode = "url";
      this.#reference.autocomplete = "off";
      this.#reference.placeholder = `${this.#options.origin}/@login/…`;
      // 貼った URL は選んだ作品より優先する。打つたびにボタンと「コードを隠す」を組み直す。
      this.#reference.addEventListener("input", () => this.#renderChosen());
      const reference = document.createElement("label");
      reference.className = "app-field";
      reference.appendChild(
        document.createTextNode("または作品ページの URL (誰の作品でも)")
      );
      reference.appendChild(this.#reference);

      this.#hideCode.type = "checkbox";
      this.#hideCode.name = "hideCode";
      this.#hideCode.id = "studio-entry-hide-code";
      const hide = document.createElement("label");
      hide.className = "studio-checkbox";
      hide.appendChild(this.#hideCode);
      hide.appendChild(
        document.createTextNode("コードを隠す (動きだけを見せる)")
      );
      const hideNote = this.#message(
        "限定公開の作品だけに付けられます。作品や Gist の URL を知っている人にはコードが見えます。"
      );
      this.#hostFields.appendChild(reference);
      this.#hostFields.appendChild(hide);
      this.#hostFields.appendChild(hideNote);
    } else {
      this.#hostFields.hidden = true;
    }

    this.#error.className = "app-dialog-error";
    this.#error.id = "studio-entry-error";
    this.#error.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";
    const cancel = this.#cancel;
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = "やめる";
    cancel.addEventListener("click", () => {
      if (!this.#busy) this.#dialog.close();
    });
    this.#proceed.type = "button";
    this.#proceed.id = "studio-entry-confirm";
    this.#proceed.className = "button button-primary app-dialog-proceed";
    this.#proceed.addEventListener("click", () => void this.#submit());
    actions.appendChild(cancel);
    actions.appendChild(this.#proceed);

    for (const node of [
      this.#heading,
      this.#target,
      this.#notes,
      this.#list,
      this.#hostFields,
      this.#error,
      actions,
    ]) {
      dialog.appendChild(node);
    }
    frameDialog(dialog);
  }

  #message(text: string): HTMLParagraphElement {
    const element = document.createElement("p");
    element.className = "app-note";
    element.textContent = text;
    return element;
  }

  #renderNotes(target: EntryTarget): void {
    const notes: HTMLElement[] = [];
    // 締切後の印は出した作品にだけ付く (ピックには付かない — `loadStudioPage`)。
    if (target.pastDeadline && this.#options.kind === "entry") {
      const note = this.#message(PAST_DEADLINE_NOTE);
      note.dataset.pastDeadlineNote = "";
      notes.push(note);
    }
    if (target.hostsOnly && this.#options.kind === "entry") {
      notes.push(this.#message(HOSTS_ONLY_NOTE));
    }
    // 1 人が出せる作品の数の上限 (#531)。ピックは数えないので、メンバーにだけ言う。
    const limit = limitNote(
      this.#options.kind,
      "none",
      target.entryLimit,
      target.limitReached
    );
    if (limit !== "") {
      const note = this.#message(limit);
      note.dataset.entryLimitNote = "";
      notes.push(note);
    }
    // 公開作品だけのコレクション (#532)。限定公開の作品は選ばせないので、切り替える場所を言う。
    if (target.publicOnly && this.#options.kind === "entry") {
      const note = this.#message(PUBLIC_ONLY_NOTE);
      note.dataset.publicOnlyNote = "";
      notes.push(note);
    }
    if (this.#options.unlisted) {
      const note = this.#message(EXPOSURE_NOTE);
      note.dataset.exposureNote = "";
      notes.push(note);
    }
    if (this.#options.kind === "pick") {
      const note = this.#message(PICK_NOTE);
      note.dataset.pickNote = "";
      notes.push(note);
    }
    // 主催が Gist をまとめて取得できるスタジオ (#446 / ADR 0087)。対象はメンバーが出した
    // 作品だけなので、ピックには出さない (エディタの出すダイアログと同じ)。
    if (this.#gistCloneNoticed()) {
      const note = this.#message(GIST_CLONE_SUBMIT_NOTICE[pageLocale()]);
      note.dataset.gistCloneNotice = "";
      notes.push(note);
    }
    // 作業中を見せ合うコレクション (#859 / ADR 0131)。出すと、エディタで開いている間
    // 所属者に見えるようになる。主催のピックは結び付きを作らないので出さない。
    if (target.shareWork && this.#options.kind === "entry") {
      const note = this.#message(SHARE_WORK_SUBMIT_NOTICE[pageLocale()]);
      note.dataset.shareWorkNotice = "";
      notes.push(note);
    }
    this.#notes.replaceChildren(...notes);
  }

  /** Gist をまとめて取得できることを、このダイアログで知らせるか。 */
  #gistCloneNoticed(): boolean {
    return this.#options.gistClone && this.#options.kind === "entry";
  }

  #renderList(target: EntryTarget): void {
    const sketches = this.#options.sketches;
    if (sketches.length === 0) {
      if (this.#options.kind === "pick") {
        this.#list.replaceChildren();
        this.#list.hidden = true;
        return;
      }
      const empty = this.#message("保存した作品がありません。");
      const link = document.createElement("a");
      link.href = "/edit";
      link.textContent = "エディタ";
      empty.appendChild(document.createTextNode(" "));
      empty.appendChild(link);
      empty.appendChild(
        document.createTextNode("で作って保存してから出してください。")
      );
      empty.id = "studio-entry-empty";
      this.#list.replaceChildren(empty);
      this.#list.hidden = false;
      return;
    }

    const group = document.createElement("fieldset");
    group.className = "studio-submit-studio";
    const legend = document.createElement("legend");
    legend.textContent =
      this.#options.kind === "pick" ? "自分の作品から" : "出す作品";
    group.appendChild(legend);
    for (const sketch of sketches) {
      group.appendChild(
        this.#option(
          sketch,
          target.states[sketch.id] ?? "none",
          target.limitReached,
          target.publicOnly
        )
      );
    }
    this.#list.replaceChildren(group);
    this.#list.hidden = false;

    // メンバーには、まだ出していない (か出し直せる) 最初の作品を選んでおく。主催は
    // URL を貼ることもあるので、何も選ばずに開く。
    if (this.#options.kind === "entry") {
      const first = [
        ...this.#list.querySelectorAll<HTMLInputElement>(
          "input[name='sketch']"
        ),
      ].find((input) => !input.disabled && input.dataset.state !== "submitted");
      if (first !== undefined) first.checked = true;
    }
  }

  #option(
    sketch: EntrySketch,
    state: SubmitTargetState,
    limitReached: boolean,
    publicOnly: boolean
  ): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "studio-submit-option";
    label.dataset.state = state;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "sketch";
    input.value = sketch.id;
    input.dataset.state = state;
    // 上限に達したメンバーには、まだ出していない作品を選ばせない (出し直しは選べる — #531)。
    // 公開作品だけのコレクションでは、限定公開の作品を選ばせない (出し直しも — #532)。
    input.disabled =
      state === "conflict" ||
      (this.#options.kind === "entry" && state === "none" && limitReached) ||
      publicOnlyBlocks(this.#options.kind, publicOnly, sketch.visibility);
    const title = document.createElement("span");
    title.className = "studio-submit-title";
    title.textContent =
      sketch.visibility === "unlisted"
        ? `${sketch.title} (限定公開)`
        : sketch.title;
    label.appendChild(input);
    label.appendChild(title);
    const note = submitStateNote(this.#options.kind, state);
    if (note !== "") {
      const small = document.createElement("small");
      small.className = "studio-submit-state";
      small.textContent = note;
      label.appendChild(small);
    }
    return label;
  }

  /** 選んでいる自分の作品。URL を貼っていれば (そちらが優先なので) null。 */
  #chosenSketch(): EntrySketch | null {
    if (this.#pasted() !== "") return null;
    const checked = this.#list.querySelector<HTMLInputElement>(
      "input[name='sketch']:checked"
    );
    return checked === null ? null : (this.#byId.get(checked.value) ?? null);
  }

  #pasted(): string {
    return this.#options.kind === "pick" ? this.#reference.value.trim() : "";
  }

  /** 選んだものに合わせて、送るボタンと「コードを隠す」を組み直す。 */
  #renderChosen(): void {
    const target = this.#current;
    const pasted = this.#pasted();
    const chosen = this.#chosenSketch();

    // コードを隠せるのは限定公開の作品だけ (`canHideCode`)。URL を貼ったときはページの
    // 側では公開範囲が分からないので有効にして、API の答え (400) に任せる。
    if (this.#options.kind === "pick") {
      const hideable = pasted !== "" || chosen?.visibility === "unlisted";
      this.#hideCode.disabled = !hideable || this.#busy;
      if (!hideable) this.#hideCode.checked = false;
      // 置いてある作品を選び直したら、前の置き方 (コードを隠したか) に合わせる。
      const chosenId = chosen?.id ?? null;
      if (hideable && chosenId !== this.#hideCodeFor) {
        this.#hideCode.checked =
          chosenId !== null && (target?.hiddenCode.includes(chosenId) ?? false);
      }
      this.#hideCodeFor = chosenId;
    }

    if (this.#busy) return;
    if (target === null || (pasted === "" && chosen === null)) {
      this.#proceed.textContent = submitActionLabel(
        this.#options.kind,
        "submit"
      );
      this.#proceed.disabled = true;
      return;
    }
    // 貼った URL の作品が置かれているかはページの側では分からない。出す (置く) と言い、
    // 置き直しかどうかは API に任せる (同じ種類なら版と時刻を上書きする)。
    // 今の版を出している作品も出し直せる (エディタと違い、保存で版は進まない)。出し直すと
    // 時刻と、そのときのスタジオの見える範囲で記録し直す (ADR 0043 の決定 6)。
    const action =
      chosen === null
        ? "submit"
        : submitAction(target.states[chosen.id] ?? "none", true);
    this.#proceed.textContent = submitActionLabel(this.#options.kind, action);
    this.#proceed.disabled = action === null;
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  #setBusy(busy: boolean): void {
    this.#busy = busy;
    // 型引数で絞らず `instanceof` で確かめる。Worker の型 (HTMLRewriter の `Element`) と
    // 重なる型検査の中で、`HTMLSelectElement` を型引数に渡せないため (submit-dialog.ts と同じ)。
    for (const control of this.#dialog.querySelectorAll("input, select")) {
      if (
        !(control instanceof HTMLInputElement) &&
        !(control instanceof HTMLSelectElement)
      ) {
        continue;
      }
      if (busy) {
        control.dataset.wasDisabled = control.disabled ? "1" : "";
        control.disabled = true;
      } else {
        control.disabled = control.dataset.wasDisabled === "1";
      }
    }
    this.#cancel.disabled = busy;
    if (busy) {
      this.#proceed.disabled = true;
      this.#proceed.textContent = "送っています…";
    } else {
      this.#renderChosen();
    }
  }

  async #submit(): Promise<void> {
    const target = this.#current;
    if (this.#busy || target === null) return;
    const pasted = this.#pasted();
    const chosen = this.#chosenSketch();
    const sketch = pasted !== "" ? pasted : (chosen?.id ?? "");
    if (sketch === "") {
      this.#setError("出す作品を選ぶか、作品の URL を入れてください");
      return;
    }

    // 主催だけのコレクションでも、公開の作品はフィードから見える。知らせるだけで止めない
    // (#273 / ADR 0055)。主催のピックは主催だけが見るかに関わらないので尋ねない。
    if (
      target.hostsOnly &&
      this.#options.kind === "entry" &&
      chosen?.visibility === "public" &&
      !(await askConfirm(PUBLIC_IN_HOSTS_ONLY_CONFIRM))
    ) {
      return;
    }
    // 無効にしたチェックは送らない (= 隠さない)。
    const hideCode = !this.#hideCode.disabled && this.#hideCode.checked;
    const url = `/api/studios/${encodeURIComponent(this.#options.studioId)}/collections/${encodeURIComponent(target.collectionId)}/entries`;

    this.#setBusy(true);
    this.#setError(null);
    // 出せたら読み直す。読み直しの間にボタンを戻すと、二度押しで送り直せてしまう。
    let done = false;
    try {
      // 作品を外へ出す操作なので、利用規約への同意が要ると断られうる (#290)。
      // 同意してもらえたら同じ操作を一度だけやり直す。
      const result = await retryAfterTerms(
        () =>
          sendJson(url, "POST", {
            sketch,
            hideCode,
            // 主催が Gist をまとめて取得できることを、このダイアログで知らせたか (#446)。
            gistCloneNotice: this.#gistCloneNoticed(),
          }),
        termsVersionOf,
        confirmTerms
      );
      if (!result.ok) {
        this.#setError(result.message);
        return;
      }
      done = true;
      location.reload();
    } finally {
      if (!done) this.#setBusy(false);
    }
  }
}
