/**
 * エディタの「作品」のタブで、説明・タグ・AI の関与と、派生なら「何を変えたか」を編集する。
 *
 * 送るボタンは、直したときから出す (#1275)。送った後は「保存しました」と言って残り、次に直すと
 * また送れる。
 */
import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import "../../styles/button.css";
import "../../styles/dialog.css";
import "../../styles/sketch-drawer.css";

import {
  AI_INVOLVEMENTS,
  aiInvolvementDescription,
  aiInvolvementLabel,
  isAiInvolvement,
  type AiInvolvement,
} from "../../lib/sketches/ai-involvement";
import { licenseAssetNote } from "../../lib/sketches/license";
import {
  DESCRIPTION_MAX_LENGTH,
  normalizeDescription,
  normalizeRemixNote,
  SketchInputError,
} from "../../lib/sketches/sketch";
import {
  formatTagInput,
  parseTagInput,
  TAGS_MAX_COUNT,
  TAG_MAX_LENGTH,
} from "../../lib/sketches/tags";

import {
  EMPTY_SKETCH_INFO,
  submitSketchInfo,
  type SketchInfo,
  type SketchInfoPanelOptions,
  type SketchInfoSubmitResult,
} from "./sketch-info";

const t = savingMessages(pageLocale());

/** 選択肢の「未指定」の値 (select は文字列しか持てない)。 */
const UNSPECIFIED_VALUE = "";

export interface SketchEditDrawerOptions extends SketchInfoPanelOptions {
  /** 作品が使っているアセットの数 (ライセンスの断り — #395)。開くたびに引く。 */
  getAssetCount(): number;
}

export class SketchEditDrawer {
  readonly #drawer: HTMLElement;
  readonly #options: SketchEditDrawerOptions;
  readonly #description: HTMLTextAreaElement;
  readonly #tags: HTMLInputElement;
  readonly #remixNote: HTMLInputElement;
  readonly #aiInvolvement: HTMLSelectElement;
  readonly #aiInvolvementHint: HTMLElement;
  readonly #licenseAssets: HTMLElement;
  readonly #error: HTMLElement;
  readonly #proceed: HTMLButtonElement;

  #info: SketchInfo = EMPTY_SKETCH_INFO;
  #frozen = false;
  #busy = false;

  constructor(drawer: HTMLElement, options: SketchEditDrawerOptions) {
    this.#drawer = drawer;
    this.#options = options;
    this.#description = this.#find<HTMLTextAreaElement>("#description-input");
    this.#tags = this.#find<HTMLInputElement>("#tags-input");
    this.#remixNote = this.#find<HTMLInputElement>("#remix-note-input");
    this.#aiInvolvement = this.#find<HTMLSelectElement>(
      "#ai-involvement-select"
    );
    this.#aiInvolvementHint = this.#find("#ai-involvement-hint");
    this.#licenseAssets = this.#find("#license-assets-note");
    this.#error = this.#find("#sketch-info-error");
    this.#proceed = this.#find<HTMLButtonElement>("#sketch-info-confirm");

    this.#buildControls();
  }

  setSaved(saved: boolean): void {
    this.#drawer.hidden = !saved;
  }

  /** 説明・タグ・AI の関与。作品を開いたとき・別の作品に切り替えたときに渡される。 */
  setInfo(info: SketchInfo): void {
    this.#info = info;
    this.#fill();
    this.#setError(null);
    this.#proceed.hidden = true;
  }

  /** 凍結した作品か (ADR 0026)。凍結した作品はもう Gist に書けない。 */
  setFrozen(frozen: boolean): void {
    this.#frozen = frozen;
    this.#setBusy(this.#busy);
  }

  open(): void {
    this.#description.focus();
  }

  refreshAssets(): void {
    const note = licenseAssetNote(this.#options.getAssetCount(), pageLocale());
    this.#licenseAssets.hidden = note === null;
    this.#licenseAssets.textContent = note ?? "";
  }

  // `HTMLSelectElement` は Workers の `Element` の型と `remove` がぶつかるので、縛らない。
  #find<T = HTMLElement>(selector: string): T {
    const element = this.#drawer.querySelector(selector);
    if (element === null) {
      throw new Error(`作品情報の編集のドロワーに ${selector} がありません`);
    }
    return element as T;
  }

  #buildControls(): void {
    this.#drawer.addEventListener("input", () => {
      this.#proceed.hidden = false;
      if (!this.#busy) this.#proceed.textContent = t.saveInfo;
    });
    this.#description.addEventListener("keydown", (event) => {
      // 説明は改行を持てるので、Enter は改行のまま。⌘/Ctrl+Enter で送る (エディタの実行と
      // 同じ手つき)。ページの実行のショートカットまで届かせない。
      if (event.key !== "Enter" || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      event.stopPropagation();
      void this.#run();
    });
    for (const line of [this.#tags, this.#remixNote]) {
      line.addEventListener("keydown", (event) => {
        // 変換確定の Enter で送らない (日本語を打っている最中に確定する)。
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        void this.#run();
      });
    }
    this.#proceed.addEventListener("click", () => void this.#run());

    // AI の関与 (#458 / ADR 0071)。「未申告」はいつでも選び直せる値として先頭に置く。
    const choices: [value: string, label: string][] = [
      [UNSPECIFIED_VALUE, t.aiUndeclared],
      ...AI_INVOLVEMENTS.map((value): [string, string] => [
        value,
        aiInvolvementLabel(value, pageLocale()),
      ]),
    ];
    for (const [value, label] of choices) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      this.#aiInvolvement.appendChild(option);
    }
    this.#aiInvolvement.addEventListener("change", () =>
      this.#renderAiInvolvementHint()
    );

    this.#find("#sketch-info-note").textContent = t.infoRules(
      DESCRIPTION_MAX_LENGTH,
      TAGS_MAX_COUNT,
      TAG_MAX_LENGTH
    );
    this.#find("#license-scope-note").textContent = t.licenseNote;
    this.#find("#ai-involvement-note").textContent = t.aiNote;
  }

  #fill(): void {
    this.#description.value = this.#info.description;
    this.#tags.value = formatTagInput(this.#info.tags);
    this.#find("#remix-note-field").hidden = this.#info.remixNote === null;
    this.#remixNote.value = this.#info.remixNote ?? "";
    this.#aiInvolvement.value = this.#info.aiInvolvement ?? UNSPECIFIED_VALUE;
    this.#renderAiInvolvementHint();
    this.refreshAssets();
  }

  /** 選んでいる段階の説明。未申告なら、選ばなくてよいことを言う。 */
  #renderAiInvolvementHint(): void {
    const value = this.#aiInvolvement.value;
    this.#aiInvolvementHint.textContent = this.#frozen
      ? t.aiFrozen
      : isAiInvolvement(value)
        ? aiInvolvementDescription(value, pageLocale())
        : t.aiUndeclaredHint;
    this.#aiInvolvement.title = this.#aiInvolvementHint.textContent;
  }

  /** 選んでいる AI の関与の申告。凍結した作品では開いたときの値のまま。 */
  #chosenAiInvolvement(): AiInvolvement | null {
    if (this.#frozen) return this.#info.aiInvolvement;
    const value = this.#aiInvolvement.value;
    return isAiInvolvement(value) ? value : null;
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  /** 送っている間は入力も閉じる操作も止める。 */
  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#proceed.disabled = busy;
    this.#proceed.textContent = busy ? t.saving : t.saveInfo;
    this.#description.disabled = busy;
    this.#tags.disabled = busy;
    this.#remixNote.disabled = busy;
    this.#aiInvolvement.disabled = busy || this.#frozen;
    this.#renderAiInvolvementHint();
  }

  /**
   * 書き替えを送る。形の検査はここでも通す (`normalizeDescription` / `parseTagInput`)。
   * 規則そのものは 1 か所 (`lib/sketches/`) にあるので、サーバと 2 度見ても食い違わない。
   */
  async #run(): Promise<void> {
    if (this.#busy) return;

    let info: SketchInfo;
    try {
      info = {
        description: normalizeDescription(
          this.#description.value,
          pageLocale()
        ),
        tags: parseTagInput(this.#tags.value, pageLocale()),
        aiInvolvement: this.#chosenAiInvolvement(),
        remixNote:
          this.#info.remixNote === null
            ? null
            : normalizeRemixNote(this.#remixNote.value, pageLocale()),
      };
    } catch (error) {
      if (!(error instanceof SketchInputError)) throw error;
      this.#setError(error.message);
      return;
    }

    this.#setBusy(true);
    this.#setError(null);
    let result: SketchInfoSubmitResult;
    try {
      result = await submitSketchInfo(
        { info, previous: this.#info },
        this.#options
      );
    } finally {
      this.#setBusy(false);
    }
    if (!result.ok) {
      // 失敗したら閉じない。打ち直しがその場でできる。
      this.#setError(result.message);
      return;
    }
    this.setInfo(info);
    this.#proceed.hidden = false;
    this.#proceed.textContent = t.infoSaved;
  }
}
