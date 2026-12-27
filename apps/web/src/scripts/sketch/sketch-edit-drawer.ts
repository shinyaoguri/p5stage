/**
 * エディタの「作品」のタブで、説明・タグ・AI の関与と、派生なら「何を変えたか」を編集する。
 *
 * 直したら自動で保存し、状態を見出しの隣に出す (ADR 1461)。説明は手が止まったら、選ぶものは
 * すぐ送る。タグは打ちかけの語が一覧に載らないよう、欄を離れるか Enter で送る。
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

import type { AutoSaver, Collected } from "../autosave/auto-saver";
import { setFieldError } from "../autosave/field-error";
import { startAutoSave } from "../autosave/save-state";

import { changedSketchInfo } from "./save-sketch-info";
import {
  EMPTY_SKETCH_INFO,
  type SketchInfo,
  type SketchInfoPanelOptions,
} from "./sketch-info";

const t = savingMessages(pageLocale());

/** 選択肢の「未指定」の値 (select は文字列しか持てない)。 */
const UNSPECIFIED_VALUE = "";

/** タグを、欄を離れなくても送るまで。打ちかけの語を送らないよう長く待つ。 */
const TAGS_IDLE_MS = 5_000;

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
  readonly #saver: AutoSaver;

  /** 保存してある値。 */
  #info: SketchInfo = EMPTY_SKETCH_INFO;
  #frozen = false;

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
    this.#saver = startAutoSave(this.#find("[data-save-state-root]"), () =>
      this.#collect()
    );

    this.#buildControls();
  }

  setSaved(saved: boolean): void {
    this.#drawer.hidden = !saved;
  }

  /** 説明・タグ・AI の関与。作品を開いたとき・別の作品に切り替えたときに渡される。 */
  setInfo(info: SketchInfo): void {
    this.#info = info;
    this.#fill();
    this.#saver.reset();
  }

  /** 残りを送り、返事を待つ (自前の出口で移る前)。 */
  flush(): Promise<void> {
    return this.#saver.flush();
  }

  /** 凍結した作品か (ADR 0026)。凍結した作品はもう Gist に書けない。 */
  setFrozen(frozen: boolean): void {
    this.#frozen = frozen;
    this.#aiInvolvement.disabled = frozen;
    this.#renderAiInvolvementHint();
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
    this.#drawer.addEventListener("input", (event) => {
      const typing = event.target === this.#tags ? TAGS_IDLE_MS : undefined;
      this.#saver.touch(typing);
    });
    this.#drawer.addEventListener("change", () => this.#saver.commit());
    this.#description.addEventListener("keydown", (event) => {
      // 説明は改行を持てるので、Enter は改行のまま。⌘/Ctrl+Enter で送る (エディタの実行と
      // 同じ手つき)。ページの実行のショートカットまで届かせない。
      if (event.key !== "Enter" || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      event.stopPropagation();
      this.#saver.commit();
    });
    for (const line of [this.#tags, this.#remixNote]) {
      line.addEventListener("keydown", (event) => {
        // 変換確定の Enter で送らない (日本語を打っている最中に確定する)。
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        this.#saver.commit();
      });
    }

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

  /** 欄の値を整える。受け取れなければ、欄の下に理由を出して null。 */
  #read<T>(
    field: HTMLInputElement | HTMLTextAreaElement,
    parse: (value: string) => T
  ): T | null {
    try {
      const value = parse(field.value);
      setFieldError(field, null);
      return value;
    } catch (error) {
      if (!(error instanceof SketchInputError)) throw error;
      setFieldError(field, error.message);
      return null;
    }
  }

  /**
   * いま送るもの。形の検査はここでも通す。規則そのものは 1 か所 (`lib/sketches/`) に
   * あるので、サーバと 2 度見ても食い違わない。
   */
  #collect(): Collected {
    const locale = pageLocale();
    const derived = this.#info.remixNote !== null;
    const description = this.#read(this.#description, (value) =>
      normalizeDescription(value, locale)
    );
    const tags = this.#read(this.#tags, (value) =>
      parseTagInput(value, locale)
    );
    const remixNote = derived
      ? this.#read(this.#remixNote, (value) =>
          normalizeRemixNote(value, locale)
        )
      : null;
    if (
      description === null ||
      tags === null ||
      (derived && remixNote === null)
    ) {
      return { kind: "invalid" };
    }
    const info: SketchInfo = {
      description,
      tags,
      aiInvolvement: this.#chosenAiInvolvement(),
      remixNote,
    };
    const changed = changedSketchInfo(info, this.#info);
    if (changed === null) return { kind: "clean" };
    return {
      kind: "ready",
      send: () => this.#options.onSave(changed),
      settled: () => {
        this.#info = info;
      },
    };
  }
}
