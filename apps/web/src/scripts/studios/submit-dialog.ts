/**
 * エディタの「スタジオへ出す」(#277 / ADR 0059)。
 *
 * 書いている最中の作品を、所属するスタジオのコレクションへ出す。スタジオのページの
 * 「作品を出す」と同じ API (`POST /api/studios/:id/collections/:cid/entries`) を叩き、
 * 何を許すかもそちらが決める。ここは段取りを 1 つの操作にまとめる。
 *
 * - **保存してから出す** (#277 の決定 1)。保存していない変更があれば保存し、その版を出す。
 *   一度も保存していない作品は、ここで公開範囲とライセンスを選んでから保存する (初期値は
 *   設定の既定。エディタの保存は尋ねない — #87 の段階 5 — ので、出す前に決める場所を
 *   ここに持つ)
 * - **出した版は固定し、出し直しは明示する** (決定 2)。出した後に保存し直したら、候補に
 *   「出した版より新しい保存があります」と示し、「出し直す」で版を進める
 * - **自分の作品だけ** (決定 3)。主催が出すと、スタジオのページと同じくピックになる
 * - 案内はスタジオのページと同じものを出す: URL を知る人に見えるスタジオ (#283)、
 *   主催だけのコレクションに公開作品を出す確認 (#273)、スタジオの既定のライセンス (#291)、
 *   主催が Gist をまとめて取得できること (#446)
 *
 * コードを隠すピック (#273) はスタジオのページからだけ置ける。エディタは書いている最中の
 * 自分の作品を扱う場なので、判定と画面を単純に保つ。
 */

import "../../styles/dialog.css";
import "../../styles/studio-submit.css";
import { askConfirm } from "../ui/confirm-dialog";
import { frameDialog } from "../ui/dialog-frame";

import { LICENSES, isLicense, type License } from "../../lib/sketches/license";
import { publicOnlyBlocks } from "../../lib/studios/access";
import type { Visibility } from "../../lib/sketches/sketch";
import {
  studioLicenseAdvice,
  type StudioLicenseAdvice,
} from "../../lib/studios/license";
import { GIST_CLONE_SUBMIT_NOTICE } from "../../lib/studios/gist-clone";
import { studioPath } from "../../lib/studios/paths";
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
import type { LicenseState } from "../sketch/license-change";
import { appendLicenseOptions } from "../sketch/license-select";

import { chosenAdviceLicense, licenseAdviceNodes } from "./license-advice";
import {
  PUBLIC_IN_HOSTS_ONLY_CONFIRM,
  sendJson,
  termsVersionOf,
} from "./studio-forms";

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
  /** 今のライセンスと変えられる先。保存前・引けていなければ null。 */
  readonly license: LicenseState | null;
}

/** 初回の保存で決める値。 */
export interface FirstSaveChoice {
  readonly visibility: "public" | "unlisted";
  readonly license: License;
}

export type SubmitSaveResult =
  | { readonly ok: true; readonly sketchId: string }
  | { readonly ok: false; readonly message: string };

export interface StudioSubmitDialogOptions {
  getSketch(): SubmitSketchState;
  /** 初回の保存の初期値 (設定の既定)。開いた時点の値を引く。 */
  getDefaults(): FirstSaveChoice;
  /**
   * 保存していない変更を保存する。初回なら `first` で作る。保存し終えた (送っていない
   * 変更が残っていない) ときだけ ok を返す。
   */
  save(first: FirstSaveChoice): Promise<SubmitSaveResult>;
  /** 保存した作品のライセンスを変える (Gist の LICENSE も)。失敗なら理由。 */
  changeLicense(license: License): Promise<string | null>;
  /** 出せた。トーストなどで知らせる。 */
  onSubmitted(message: string, studioUrl: string): void;
}

/** URL を知る人に見えるスタジオの知らせ。スタジオのページの出す欄と同じ言葉。 */
export const EXPOSURE_NOTE =
  "このスタジオは URL を知る人が見られます。限定公開の作品も、ここに出すと URL を知る人に見えます。";

/** 主催が出すとピックになることの知らせ。 */
export const PICK_NOTE =
  "あなたはこのスタジオの主催なので、主催のピックとして置きます。";

const NOT_OWN =
  "スタジオへ出せるのは自分の作品だけです。派生させて自分の作品にしてから出してください。";

const NO_TARGETS = "所属するスタジオに、作品を出せるコレクションがありません。";

/** 候補 1 つ (コレクションと、その属するスタジオ)。 */
interface Choice {
  readonly studio: SubmitTargetStudio;
  readonly collection: SubmitTarget;
}

/** 状態の添え書き。何も言わなければ空。 */
function stateNote(studio: SubmitTargetStudio, target: SubmitTarget): string {
  const notes: string[] = [];
  const state = submitStateNote(studio.kind, target.state);
  if (state !== "") notes.push(state);
  if (target.draft) notes.push("準備中");
  // 受付前・締切で受付を終えたコレクションには、メンバーは出せない (#530)。
  const receiving = receivingNote(
    studio.kind,
    target.receiving,
    target.opensAt,
    Intl.DateTimeFormat().resolvedOptions().timeZone
  );
  if (receiving !== "") notes.push(receiving);
  // 1 人が出せる作品の数の上限 (#531)。達していれば取り下げてから出すよう言う。
  const limit = limitNote(
    studio.kind,
    target.state,
    target.entryLimit,
    target.limitReached
  );
  if (limit !== "") notes.push(limit);
  // 公開作品だけのコレクション (#532)。候補では条件だけを言い、止めるかは選んだときに
  // 作品の公開範囲 (保存前なら欄で選んでいる範囲) で決める (`#renderChosen`)。
  const publicOnly = publicOnlyNote(studio.kind, target.publicOnly, "public");
  if (publicOnly !== "") notes.push(publicOnly);
  // 締切後の印は出した作品にだけ付く (ピックには付かない — `loadStudioPage`)。
  if (
    target.pastDeadline &&
    studio.kind === "entry" &&
    target.receiving === "open"
  ) {
    notes.push("締切を過ぎています (出すと締切後の印が付きます)");
  }
  return notes.join("・");
}

export class StudioSubmitDialog {
  readonly #options: StudioSubmitDialogOptions;
  readonly #dialog = document.createElement("dialog");
  readonly #saveSection = document.createElement("div");
  readonly #saveNote = document.createElement("p");
  readonly #firstSave = document.createElement("div");
  readonly #visibility = document.createElement("select");
  readonly #license = document.createElement("select");
  readonly #list = document.createElement("div");
  readonly #notes = document.createElement("div");
  readonly #advice = document.createElement("div");
  readonly #error = document.createElement("p");
  readonly #proceed = document.createElement("button");
  #sketch: SubmitSketchState | null = null;
  #choices = new Map<string, Choice>();
  #advised: StudioLicenseAdvice = { kind: "none" };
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
    this.#list.replaceChildren(
      this.#message("出せるコレクションを確かめています…")
    );
    this.#renderChosen();
    if (!this.#dialog.open) this.#dialog.showModal();
    if (sketch.frozen) {
      this.#list.replaceChildren(
        this.#message("Gist が削除された作品は保存できないため、出せません。")
      );
      return;
    }
    void this.#load(sketch.sketchId);
  }

  #build(): void {
    const dialog = this.#dialog;
    dialog.className = "app-dialog studio-submit-dialog";
    dialog.id = "studio-submit-dialog";

    const heading = document.createElement("h2");
    heading.textContent = "スタジオへ出す";

    // 保存の段取り。保存前の作品だけ、公開範囲とライセンスを選ぶ。
    this.#saveSection.className = "studio-submit-save";
    this.#saveNote.className = "app-note";
    this.#saveNote.id = "studio-submit-save-note";

    this.#visibility.name = "visibility";
    this.#visibility.id = "studio-submit-visibility";
    this.#visibility.className = "field";
    this.#visibility.appendChild(
      new Option("限定公開 (URL を知る人だけ)", "unlisted")
    );
    this.#visibility.appendChild(
      new Option("公開 (ギャラリーに載る)", "public")
    );
    this.#license.name = "license";
    this.#license.id = "studio-submit-license";
    this.#license.className = "field";
    appendLicenseOptions(this.#license, LICENSES);
    // 保存のライセンスを選び直したら、スタジオの既定との知らせも組み直す。
    this.#license.addEventListener("change", () => this.#renderChosen());
    // 公開範囲で、公開作品だけのコレクションへ出せるかが変わる (#532)。
    this.#visibility.addEventListener("change", () => this.#renderChosen());
    this.#firstSave.className = "studio-submit-first-save";
    this.#firstSave.appendChild(this.#field("公開範囲", this.#visibility));
    this.#firstSave.appendChild(this.#field("ライセンス", this.#license));
    this.#saveSection.appendChild(this.#saveNote);
    this.#saveSection.appendChild(this.#firstSave);

    this.#list.className = "studio-submit-list";
    this.#list.id = "studio-submit-list";
    this.#list.addEventListener("change", () => this.#renderChosen());

    this.#notes.className = "studio-submit-notes";
    this.#notes.id = "studio-submit-notes";
    this.#advice.className = "studio-submit-advice";
    this.#advice.id = "studio-submit-advice";
    this.#advice.setAttribute("aria-live", "polite");

    this.#error.className = "app-dialog-error";
    this.#error.id = "studio-submit-error";
    this.#error.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = "やめる";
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
    dialog.appendChild(this.#advice);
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
      this.#license.value = defaults.license;
      this.#saveNote.textContent =
        "この作品はまだ保存していません。公開範囲とライセンスを決めて保存してから出します。どちらも後からスケッチのメニューで変えられます。";
      this.#firstSave.hidden = false;
      this.#saveSection.hidden = false;
      return;
    }
    this.#firstSave.hidden = true;
    this.#saveSection.hidden = !sketch.hasUnsavedChanges;
    this.#saveNote.textContent = sketch.hasUnsavedChanges
      ? "保存していない変更があります。保存してから、その版を出します。"
      : "";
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
        this.#list.replaceChildren(this.#message(NOT_OWN));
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
      this.#list.replaceChildren(
        this.#message(
          "出せるコレクションを引けませんでした。開き直してください。"
        )
      );
      return;
    }
    if (ticket !== this.#request) return;
    this.#renderList(studios);
  }

  #renderList(studios: readonly SubmitTargetStudio[]): void {
    this.#choices = new Map();
    if (studios.length === 0) {
      const empty = this.#message(NO_TARGETS);
      const link = document.createElement("a");
      link.href = "/studios";
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "スタジオの一覧を開く";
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

    // 最初に出せる候補を選んでおく (出している候補しか無ければ何も選ばない)。
    const first = this.#list.querySelector<HTMLInputElement>(
      "input[name='collection']:not(:disabled)"
    );
    if (first !== null) first.checked = true;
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
    this.#advice.replaceChildren();
    this.#advice.hidden = true;
    this.#advised = { kind: "none" };

    if (chosen === null || sketch === null) {
      this.#proceed.textContent = "出す";
      this.#proceed.disabled = true;
      return;
    }

    const { studio, collection } = chosen;
    if (studio.visibility === "unlisted") {
      this.#notes.appendChild(
        this.#message(EXPOSURE_NOTE)
      ).dataset.exposureNote = "";
    }
    if (studio.kind === "pick") {
      this.#notes.appendChild(this.#message(PICK_NOTE)).dataset.pickNote = "";
    }
    // 主催が Gist をまとめて取得できるスタジオ (#446 / ADR 0087)。対象はメンバーが出した
    // 作品だけなので、ピックには出さない。
    if (studio.gistClone && studio.kind === "entry") {
      this.#notes.appendChild(
        this.#message(GIST_CLONE_SUBMIT_NOTICE)
      ).dataset.gistCloneNote = "";
    }

    // スタジオの既定のライセンス (#291)。保存前の作品は、保存で選ぶライセンスと比べる
    // (新しい作品は派生ではないので、どれにでもできる)。
    const advice =
      sketch.sketchId === null
        ? studioLicenseAdvice(
            studio.defaultLicense,
            isLicense(this.#license.value) ? this.#license.value : null,
            LICENSES
          )
        : sketch.license === null
          ? { kind: "none" as const }
          : studioLicenseAdvice(
              studio.defaultLicense,
              sketch.license.license,
              sketch.license.options
            );
    this.#advised = advice;
    const nodes = licenseAdviceNodes(advice);
    if (nodes.length > 0) {
      this.#advice.replaceChildren(...nodes);
      this.#advice.hidden = false;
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
          publicOnlyNote(studio.kind, collection.publicOnly, "unlisted")
        )
      ).dataset.publicOnlyNote = "";
    }

    const action = submitAction(
      collection.state,
      sketch.sketchId === null || sketch.hasUnsavedChanges
    );
    this.#proceed.textContent = submitActionLabel(studio.kind, action);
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
      this.#proceed.textContent = "送っています…";
    } else {
      this.#renderChosen();
    }
  }

  /**
   * 保存して、ライセンスを変える指定があれば変えて、出す。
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

    // 「既定に変える」を選んでいれば、保存前の作品はそのライセンスで作り、保存した作品は
    // 出す前に変える。
    const adopted = chosenAdviceLicense(this.#advice, this.#advised);
    const firstLicense = isLicense(this.#license.value)
      ? this.#license.value
      : this.#options.getDefaults().license;
    const first: FirstSaveChoice = {
      visibility: this.#visibility.value === "public" ? "public" : "unlisted",
      license:
        sketch.sketchId === null ? (adopted ?? firstLicense) : firstLicense,
    };

    this.#setBusy(true);
    this.#setError(null);
    try {
      const saved = await this.#options.save(first);
      if (!saved.ok) {
        this.#setError(
          `保存できなかったので、出していません: ${saved.message}`
        );
        return;
      }

      if (sketch.sketchId !== null && adopted !== null) {
        const failure = await this.#options.changeLicense(adopted);
        if (failure !== null) {
          this.#setError(
            `ライセンスを変えられなかったので、出していません: ${failure}`
          );
          return;
        }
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
      const verb =
        studio.kind === "pick"
          ? again
            ? "置き直しました"
            : "ピックとして置きました"
          : again
            ? "出し直しました"
            : "出しました";
      this.#dialog.close();
      this.#options.onSubmitted(
        `「${studio.title}」の「${collection.title}」に${verb}`,
        studioPath(studio.id)
      );
    } finally {
      this.#setBusy(false);
    }
  }
}
