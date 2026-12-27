/**
 * エディタの「スタジオへ出す」(#277 / ADR 0059)。
 *
 * 書いている最中の作品を、所属するスタジオのコレクションへ出す。スタジオのページの
 * 「作品を出す」と同じ API (`POST /api/studios/:id/collections/:cid/entries`) を叩き、
 * 何を許すかもそちらが決める。ここは段取りを 1 つの操作にまとめる。
 *
 * - **保存してから出す** (#277 の決定 1)。保存していない変更があれば保存し、その版を出す。
 *   一度も保存していない作品は、ここで公開範囲を選んでから保存する (初期値は設定の既定。
 *   エディタの保存は尋ねない — #87 の段階 5 — ので、出す前に決める場所をここに持つ)。
 *   ライセンスは選ばない — すべての作品が CC BY 4.0 (ADR 0098)
 * - **出した版は固定し、出し直しは明示する** (決定 2)。出した後に保存し直したら、候補に
 *   「出した版より新しい保存があります」と示し、「出し直す」で版を進める
 * - **自分の作品だけ** (決定 3)。主催が出すと、スタジオのページと同じくピックになる
 * - 案内はスタジオのページと同じものを出す: URL を知る人に見えるスタジオ (#283)、
 *   主催だけのコレクションに公開作品を出す確認 (#273)、主催が Gist をまとめて取得できること
 *   (#446)、作業中を見せ合うコレクションであること (#859)
 *
 * コードを隠すピック (#273) はスタジオのページからだけ置ける。エディタは書いている最中の
 * 自分の作品を扱う場なので、判定と画面を単純に保つ。
 */

import "../../styles/dialog.css";
import "../../styles/studio-submit.css";
import { submitMessages } from "../../lib/i18n/submit";
import { pageLocale, pagePath } from "../ui/page-locale";
import { askConfirm } from "../ui/confirm-dialog";
import { frameDialog } from "../ui/dialog-frame";

import { publicOnlyBlocks } from "../../lib/studios/access";
import type { Visibility } from "../../lib/sketches/sketch";
import { GIST_CLONE_SUBMIT_NOTICE } from "../../lib/studios/gist-clone";
import { SHARE_WORK_SUBMIT_NOTICE } from "../../lib/studios/share-work";
import { STUDIOS_PATH, studioCollectionPath } from "../../lib/studios/paths";
import {
  submitAction,
  submitActionLabel,
  limitNote,
  publicOnlyNote,
  receivingNote,
  submitStateNote,
  type SubmitTarget,
  type SubmitTargetStudio,
} from "../../lib/studios/submit-target";
import { confirmTerms } from "../legal/terms-dialog";
import { retryAfterTerms } from "../legal/terms-required";

import {
  PUBLIC_IN_HOSTS_ONLY_CONFIRM,
  sendJson,
  termsVersionOf,
} from "./studio-forms";

const t = submitMessages(pageLocale());

/** 開いた時点のエディタの作品。 */
export interface SubmitSketchState {
  /** 作品 ID。一度も保存していなければ null。 */
  readonly sketchId: string | null;
  /** 保存していない変更があるか。 */
  readonly hasUnsavedChanges: boolean;
  /** 凍結しているか (ADR 0026)。凍結した作品は保存できないので出せない。 */
  readonly frozen: boolean;
  /** 今の公開範囲 (保存した作品のとき)。 */
  readonly visibility: Visibility;
}

/** 初回の保存で決める値。 */
export interface FirstSaveChoice {
  readonly visibility: "public" | "unlisted";
}

export type SubmitSaveResult =
  | { readonly ok: true; readonly sketchId: string }
  | { readonly ok: false; readonly message: string };

export interface StudioSubmitDialogOptions {
  getSketch(): SubmitSketchState;
  /**
   * 教材を開いている回 (#1425) か、応募しようとしている回 (#1110)。候補にあれば選び、無ければ
   * 何も選ばずに、その回のページを案内する。
   */
  getPreferred?(): {
    readonly studioId: string;
    readonly collectionId: string;
  } | null;
  /** 初回の保存の初期値 (設定の既定)。開いた時点の値を引く。 */
  getDefaults(): FirstSaveChoice;
  /**
   * 保存していない変更を保存する。初回なら `first` で作る。保存し終えた (送っていない
   * 変更が残っていない) ときだけ ok を返す。
   */
  save(first: FirstSaveChoice): Promise<SubmitSaveResult>;
  /** 出せた。トーストなどで知らせる。`collectionUrl` は出した先のコレクションのページ。 */
  onSubmitted(message: string, collectionUrl: string): void;
}

/** 候補 1 つ (コレクションと、その属するスタジオ)。 */
interface Choice {
  readonly studio: SubmitTargetStudio;
  readonly collection: SubmitTarget;
}

/** 状態の添え書き。何も言わなければ空。 */
function stateNote(studio: SubmitTargetStudio, target: SubmitTarget): string {
  const notes: string[] = [];
  const state = submitStateNote(studio.kind, target.state, pageLocale());
  if (state !== "") notes.push(state);
  if (target.draft) notes.push(t.draft);
  // 受付前・締切で受付を終えたコレクションには、メンバーは出せない (#530)。
  const receiving = receivingNote(
    studio.kind,
    target.receiving,
    target.opensAt,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    pageLocale()
  );
  if (receiving !== "") notes.push(receiving);
  // 1 人が出せる作品の数の上限 (#531)。達していれば取り下げてから出すよう言う。
  const limit = limitNote(
    studio.kind,
    target.state,
    target.entryLimit,
    target.limitReached,
    pageLocale()
  );
  if (limit !== "") notes.push(limit);
  // 公開作品だけのコレクション (#532)。候補では条件だけを言い、止めるかは選んだときに
  // 作品の公開範囲 (保存前なら欄で選んでいる範囲) で決める (`#renderChosen`)。
  const publicOnly = publicOnlyNote(
    studio.kind,
    target.publicOnly,
    "public",
    pageLocale()
  );
  if (publicOnly !== "") notes.push(publicOnly);
  // 締切後の印は出した作品にだけ付く (ピックには付かない — `loadStudioPage`)。
  if (
    target.pastDeadline &&
    studio.kind === "entry" &&
    target.receiving === "open"
  ) {
    notes.push(t.late);
  }
  return notes.join(" · ");
}

export class StudioSubmitDialog {
  readonly #options: StudioSubmitDialogOptions;
  readonly #dialog = document.createElement("dialog");
  readonly #saveSection = document.createElement("div");
  readonly #saveNote = document.createElement("p");
  readonly #firstSave = document.createElement("div");
  readonly #visibility = document.createElement("select");
  readonly #list = document.createElement("div");
  readonly #notes = document.createElement("div");
  readonly #error = document.createElement("p");
  readonly #proceed = document.createElement("button");
  #sketch: SubmitSketchState | null = null;
  #choices = new Map<string, Choice>();
  #request = 0;
  #busy = false;

  constructor(options: StudioSubmitDialogOptions) {
    this.#options = options;
    this.#build();
    document.body.appendChild(this.#dialog);
  }

  /** 開く。候補は開くたびに引き直す (出した版・締切はその間にも変わる)。 */
  open(): void {
    const sketch = this.#options.getSketch();
    this.#sketch = sketch;
    this.#setError(null);
    this.#renderSave(sketch);
    this.#choices = new Map();
    this.#list.replaceChildren(this.#message(t.checking));
    this.#renderChosen();
    if (!this.#dialog.open) this.#dialog.showModal();
    if (sketch.frozen) {
      this.#list.replaceChildren(this.#message(t.frozen));
      return;
    }
    void this.#load(sketch.sketchId);
  }

  #build(): void {
    const dialog = this.#dialog;
    dialog.className = "app-dialog studio-submit-dialog";
    dialog.id = "studio-submit-dialog";

    const heading = document.createElement("h2");
    heading.textContent = t.heading;

    // 保存の段取り。保存前の作品だけ、公開範囲を選ぶ。
    this.#saveSection.className = "studio-submit-save";
    this.#saveNote.className = "app-note";
    this.#saveNote.id = "studio-submit-save-note";

    this.#visibility.name = "visibility";
    this.#visibility.id = "studio-submit-visibility";
    this.#visibility.className = "field";
    this.#visibility.appendChild(new Option(t.unlistedChoice, "unlisted"));
    this.#visibility.appendChild(new Option(t.publicChoice, "public"));
    // 公開範囲で、公開作品だけのコレクションへ出せるかが変わる (#532)。
    this.#visibility.addEventListener("change", () => this.#renderChosen());
    this.#firstSave.className = "studio-submit-first-save";
    this.#firstSave.appendChild(this.#field(t.visibility, this.#visibility));
    this.#firstSave.appendChild(this.#message(t.publicMeans));
    this.#saveSection.appendChild(this.#saveNote);
    this.#saveSection.appendChild(this.#firstSave);

    this.#list.className = "studio-submit-list";
    this.#list.id = "studio-submit-list";
    this.#list.addEventListener("change", () => this.#renderChosen());

    this.#notes.className = "studio-submit-notes";
    this.#notes.id = "studio-submit-notes";

    this.#error.className = "app-dialog-error";
    this.#error.id = "studio-submit-error";
    this.#error.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = t.cancel;
    cancel.addEventListener("click", () => this.#dialog.close());
    this.#proceed.type = "button";
    this.#proceed.id = "studio-submit-confirm";
    this.#proceed.className = "button button-primary app-dialog-proceed";
    this.#proceed.addEventListener("click", () => void this.#submit());
    actions.appendChild(cancel);
    actions.appendChild(this.#proceed);

    dialog.appendChild(heading);
    dialog.appendChild(this.#saveSection);
    dialog.appendChild(this.#list);
    dialog.appendChild(this.#notes);
    dialog.appendChild(this.#error);
    dialog.appendChild(actions);
    frameDialog(dialog);
  }

  #field(caption: string, control: Node): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "app-field";
    label.appendChild(document.createTextNode(caption));
    label.appendChild(control);
    return label;
  }

  #message(text: string): HTMLParagraphElement {
    const element = document.createElement("p");
    element.className = "app-note";
    element.textContent = text;
    return element;
  }

  #renderSave(sketch: SubmitSketchState): void {
    if (sketch.sketchId === null) {
      const defaults = this.#options.getDefaults();
      this.#visibility.value = defaults.visibility;
      this.#saveNote.textContent = t.saveFirst;
      this.#firstSave.hidden = false;
      this.#saveSection.hidden = false;
      return;
    }
    this.#firstSave.hidden = true;
    this.#saveSection.hidden = !sketch.hasUnsavedChanges;
    this.#saveNote.textContent = sketch.hasUnsavedChanges ? t.saveChanges : "";
  }

  async #load(sketchId: string | null): Promise<void> {
    const ticket = ++this.#request;
    let studios: SubmitTargetStudio[];
    try {
      const response = await fetch(
        sketchId === null
          ? "/api/studios/submit-targets"
          : `/api/studios/submit-targets?sketch=${encodeURIComponent(sketchId)}`
      );
      // 自分の作品でなければ 404 (エディタから出せるのは自分の作品だけ — #277 の決定 3)。
      if (response.status === 404) {
        if (ticket !== this.#request) return;
        this.#list.replaceChildren(this.#message(t.notOwn));
        return;
      }
      if (!response.ok) {
        throw new Error(String(response.status));
      }
      const body = (await response.json()) as {
        studios?: SubmitTargetStudio[];
      };
      studios = body.studios ?? [];
    } catch {
      if (ticket !== this.#request) return;
      this.#list.replaceChildren(this.#message(t.loadFailed));
      return;
    }
    if (ticket !== this.#request) return;
    this.#renderList(studios);
  }

  #renderList(studios: readonly SubmitTargetStudio[]): void {
    this.#choices = new Map();
    const preferred = this.#options.getPreferred?.() ?? null;
    const missing =
      preferred !== null &&
      !studios.some((studio) =>
        studio.collections.some(({ id }) => id === preferred.collectionId)
      );
    if (studios.length === 0 && !missing) {
      const empty = this.#message(t.noTargets);
      const link = document.createElement("a");
      link.href = pagePath(STUDIOS_PATH);
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = t.openStudios;
      empty.appendChild(document.createTextNode(" "));
      empty.appendChild(link);
      this.#list.replaceChildren(empty);
      this.#renderChosen();
      return;
    }

    const groups = studios.map((studio) => {
      const group = document.createElement("fieldset");
      group.className = "studio-submit-studio";
      group.dataset.studioId = studio.id;
      const legend = document.createElement("legend");
      legend.textContent = studio.title;
      group.appendChild(legend);
      for (const collection of studio.collections) {
        this.#choices.set(collection.id, { studio, collection });
        group.appendChild(this.#option(studio, collection));
      }
      return group;
    });
    this.#list.replaceChildren(...groups);
    if (missing) {
      const note = this.#message(`${t.joinFirst} `);
      note.dataset.callMissing = "";
      const link = document.createElement("a");
      link.href = pagePath(
        studioCollectionPath(preferred.studioId, preferred.collectionId)
      );
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = t.openCall;
      note.appendChild(link);
      this.#list.insertBefore(note, this.#list.firstChild);
    }

    // 最初に出せる候補を選んでおく (出している候補しか無ければ何も選ばない)。
    // 出そうとしている回があれば、それだけを選ぶ。候補に無くても受付が終わっていても、別の回を
    // 代わりに選ばない (気付かずに違う回へ出してしまう)。
    const inputs = [
      ...this.#list.querySelectorAll<HTMLInputElement>(
        "input[name='collection']"
      ),
    ];
    const first = inputs.find((input) =>
      preferred === null
        ? !input.disabled
        : input.value === preferred.collectionId
    );
    if (first !== undefined && !first.disabled) first.checked = true;
    first?.scrollIntoView({ block: "nearest" });
    this.#renderChosen();
  }

  #option(
    studio: SubmitTargetStudio,
    collection: SubmitTarget
  ): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "studio-submit-option";
    label.dataset.state = collection.state;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "collection";
    input.value = collection.id;
    // 種類が違う置き直しと、メンバーの受付の外 (#530)・上限に達した新しい出し方 (#531) は
    // API が断るので選ばせない (上限でも出し直しは選べる)。
    input.disabled =
      collection.state === "conflict" ||
      (studio.kind === "entry" &&
        (collection.receiving !== "open" ||
          (collection.state === "none" && collection.limitReached)));
    const title = document.createElement("span");
    title.className = "studio-submit-title";
    title.textContent = collection.title;
    label.appendChild(input);
    label.appendChild(title);
    const note = stateNote(studio, collection);
    if (note !== "") {
      const small = document.createElement("small");
      small.className = "studio-submit-state";
      small.textContent = note;
      label.appendChild(small);
    }
    return label;
  }

  #chosen(): Choice | null {
    const checked = this.#list.querySelector<HTMLInputElement>(
      "input[name='collection']:checked"
    );
    return checked === null ? null : (this.#choices.get(checked.value) ?? null);
  }

  /** 選んだ候補に合わせて、知らせと送るボタンを組み直す。 */
  #renderChosen(): void {
    const chosen = this.#chosen();
    const sketch = this.#sketch;
    this.#notes.replaceChildren();

    if (chosen === null || sketch === null) {
      this.#proceed.textContent = t.submit;
      this.#proceed.disabled = true;
      return;
    }

    const { studio, collection } = chosen;
    // 外に開いたスタジオ (unlisted・public) では、出した作品が外から見えると知らせる。
    if (studio.visibility !== "members") {
      this.#notes.appendChild(this.#message(t.exposure)).dataset.exposureNote =
        "";
    }
    if (studio.kind === "pick") {
      this.#notes.appendChild(this.#message(t.pickNote)).dataset.pickNote = "";
    }
    // 主催が Gist をまとめて取得できるスタジオ (#446 / ADR 0087)。対象はメンバーが出した
    // 作品だけなので、ピックには出さない。
    if (studio.gistClone && studio.kind === "entry") {
      this.#notes.appendChild(
        this.#message(GIST_CLONE_SUBMIT_NOTICE[pageLocale()])
      ).dataset.gistCloneNote = "";
    }
    // 作業中を見せ合うコレクション (#859 / ADR 0131)。出すと、エディタで開いている間
    // 所属者に見えるようになる。主催のピックは結び付きを作らないので出さない。
    if (collection.shareWork && studio.kind === "entry") {
      this.#notes.appendChild(
        this.#message(SHARE_WORK_SUBMIT_NOTICE[pageLocale()])
      ).dataset.shareWorkNotice = "";
    }

    // ステージに映す回 (#1111 / ADR 1109)。
    if (collection.stageName !== null && studio.kind === "entry") {
      this.#notes.appendChild(
        this.#message(t.staged(collection.stageName))
      ).dataset.stagedNote = "";
    }

    // 公開作品だけのコレクションに限定公開の作品は出せない (#532)。止めて、切り替えるよう言う。
    const visibility =
      sketch.sketchId === null ? this.#visibility.value : sketch.visibility;
    const notPublic = publicOnlyBlocks(
      studio.kind,
      collection.publicOnly,
      visibility === "public" ? "public" : "unlisted"
    );
    if (notPublic) {
      this.#notes.appendChild(
        this.#message(
          publicOnlyNote(
            studio.kind,
            collection.publicOnly,
            "unlisted",
            pageLocale()
          )
        )
      ).dataset.publicOnlyNote = "";
    }

    const action = submitAction(
      collection.state,
      sketch.sketchId === null || sketch.hasUnsavedChanges
    );
    this.#proceed.textContent = submitActionLabel(
      studio.kind,
      action,
      pageLocale()
    );
    this.#proceed.disabled = action === null || notPublic || this.#busy;
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  #setBusy(busy: boolean): void {
    this.#busy = busy;
    // 型引数で絞らず `instanceof` で確かめる。Worker の型 (HTMLRewriter の `Element`) と
    // 重なる型検査の中で、`HTMLSelectElement` を型引数に渡せないため (studio-forms.ts と同じ)。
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
    if (busy) {
      this.#proceed.disabled = true;
      this.#proceed.textContent = t.sending;
    } else {
      this.#renderChosen();
    }
  }

  /**
   * 保存して、出す。
   *
   * 失敗してもダイアログは閉じない。閉じると何が起きたのか読む前に消える。
   */
  async #submit(): Promise<void> {
    const chosen = this.#chosen();
    const sketch = this.#sketch;
    if (this.#busy || chosen === null || sketch === null) return;
    const { studio, collection } = chosen;

    // 公開範囲は保存の前に分かる。主催だけのコレクションでも公開の作品はフィードから
    // 見えるので、知らせて止める機会を作る (スタジオのページと同じ — #273)。
    const visibility =
      sketch.sketchId === null ? this.#visibility.value : sketch.visibility;
    if (
      collection.hostsOnly &&
      studio.kind === "entry" &&
      visibility === "public" &&
      !(await askConfirm(PUBLIC_IN_HOSTS_ONLY_CONFIRM))
    ) {
      return;
    }

    const first: FirstSaveChoice = {
      visibility: this.#visibility.value === "public" ? "public" : "unlisted",
    };

    this.#setBusy(true);
    this.#setError(null);
    try {
      const saved = await this.#options.save(first);
      if (!saved.ok) {
        this.#setError(t.saveFailed(saved.message));
        return;
      }

      // 作品を外へ出す操作なので、利用規約への同意が要ると断られうる (#290)。
      const result = await retryAfterTerms(
        () =>
          sendJson(
            `/api/studios/${encodeURIComponent(studio.id)}/collections/${encodeURIComponent(collection.id)}/entries`,
            "POST",
            {
              sketch: saved.sketchId,
              // 主催が Gist をまとめて取得できることを、このダイアログで知らせたか (#446)。
              gistCloneNotice: studio.gistClone && studio.kind === "entry",
            }
          ),
        termsVersionOf,
        confirmTerms
      );
      if (!result.ok) {
        this.#setError(result.message);
        return;
      }

      const again = collection.state !== "none";
      // 受け付けた時点で提出済み (#1188)。主催のピックは提出ではないので言い分ける。
      const done =
        studio.kind === "pick"
          ? again
            ? t.pickDoneAgain
            : t.pickDone
          : again
            ? t.doneAgain
            : t.done;
      this.#dialog.close();
      this.#options.onSubmitted(
        done(studio.title, collection.title),
        studioCollectionPath(studio.id, collection.id)
      );
    } finally {
      this.#setBusy(false);
    }
  }
}
