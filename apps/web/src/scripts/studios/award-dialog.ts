/**
 * スタジオのページで、主催が出された作品に受賞などの印を付ける (#533 / ADR 0093)。
 *
 * 作品の行の「印を付ける」(`button[data-award-edit]`) を押すと、ページに 1 つだけ作る
 * ダイアログが開く。ボタンが持つもの:
 *
 * - `data-collection-id` / `data-sketch-id` 送り先
 * - `data-sketch-title` ダイアログに出す作品の名前
 * - `data-award` / `data-award-rank` いま付いている印 (無ければ持たない)
 *
 * 同じコレクションで使った印を候補に出し (datalist)、選んだ印の並び順を埋める。同じ印を
 * 複数の作品に付けるとき (入選 ×5 など) に、並び順を打ち直させないため。
 *
 * 印は結果を発表するまで主催にしか見えない (`awardsShown`)。保存したらページを読み直す。
 */

import { submitMessages } from "../../lib/i18n/submit";
import { frameDialog } from "../ui/dialog-frame";
import { pageLocale } from "../ui/page-locale";

import { sendJson } from "./studio-forms";

const t = submitMessages(pageLocale());

/** 表の CHECK と `award.ts` に揃えた上限。画面での足切りで、正本はサーバの検証。 */
const AWARD_MAX_LENGTH = 20;
const AWARD_RANK_MAX = 99;

interface AwardTarget {
  readonly collectionId: string;
  readonly sketchId: string;
  readonly title: string;
  readonly label: string | null;
  readonly rank: number | null;
  /** 同じコレクションで使っている印と、その並び順。 */
  readonly used: ReadonlyMap<string, number>;
}

class AwardDialog {
  readonly #dialog = document.createElement("dialog");
  readonly #target = document.createElement("p");
  readonly #label = document.createElement("input");
  readonly #rank = document.createElement("input");
  readonly #suggestions = document.createElement("datalist");
  readonly #error = document.createElement("p");
  readonly #remove = document.createElement("button");
  readonly #save = document.createElement("button");
  readonly #studioId: string;
  #current: AwardTarget | null = null;
  #busy = false;

  constructor(studioId: string) {
    this.#studioId = studioId;
    this.#build();
    document.body.appendChild(this.#dialog);
  }

  open(target: AwardTarget): void {
    this.#current = target;
    this.#target.textContent = t.awardOf(target.title);
    this.#label.value = target.label ?? "";
    this.#rank.value = String(target.rank ?? 1);
    this.#suggestions.replaceChildren(
      ...[...target.used.keys()].map((label) => {
        const option = document.createElement("option");
        option.value = label;
        return option;
      })
    );
    this.#remove.hidden = target.label === null;
    this.#error.textContent = "";
    this.#dialog.showModal();
    this.#label.focus();
  }

  #build(): void {
    const dialog = this.#dialog;
    dialog.className = "app-dialog";
    dialog.id = "studio-award-dialog";
    dialog.dataset.awardDialog = "";
    dialog.setAttribute("aria-labelledby", "studio-award-heading");
    dialog.addEventListener("cancel", (event) => {
      if (this.#busy) event.preventDefault();
    });

    const heading = document.createElement("h2");
    heading.id = "studio-award-heading";
    heading.textContent = t.awardHeading;
    this.#target.className = "app-note";

    this.#suggestions.id = "studio-award-suggestions";
    this.#label.type = "text";
    this.#label.name = "award";
    this.#label.className = "field";
    this.#label.maxLength = AWARD_MAX_LENGTH;
    this.#label.autocomplete = "off";
    this.#label.placeholder = t.awardExample;
    this.#label.setAttribute("list", this.#suggestions.id);
    // 使ったことのある印を選んだら、その並び順を埋める。
    this.#label.addEventListener("input", () => {
      const rank = this.#current?.used.get(this.#label.value.trim());
      if (rank !== undefined) this.#rank.value = String(rank);
    });

    this.#rank.type = "number";
    this.#rank.name = "rank";
    this.#rank.className = "field";
    this.#rank.min = "1";
    this.#rank.max = String(AWARD_RANK_MAX);
    this.#rank.step = "1";
    this.#rank.inputMode = "numeric";

    const note = document.createElement("p");
    note.className = "app-note";
    note.textContent = t.awardNote;

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = t.cancel;
    cancel.addEventListener("click", () => {
      if (!this.#busy) dialog.close();
    });
    this.#remove.type = "button";
    this.#remove.className = "button";
    this.#remove.textContent = t.awardRemove;
    this.#remove.dataset.awardRemove = "";
    this.#remove.addEventListener("click", () => void this.#send(null));
    this.#save.type = "button";
    this.#save.className = "button button-primary app-dialog-proceed";
    this.#save.textContent = t.awardGive;
    this.#save.dataset.awardSave = "";
    this.#save.addEventListener("click", () => {
      const label = this.#label.value.trim();
      // 空のままなら「外す」と同じ (サーバも空を null に読む)。
      void this.#send(
        label === "" ? null : { award: label, rank: Number(this.#rank.value) }
      );
    });
    for (const node of [cancel, this.#remove, this.#save]) {
      actions.appendChild(node);
    }

    for (const node of [
      heading,
      this.#target,
      field(t.awardLabel(AWARD_MAX_LENGTH), this.#label),
      this.#suggestions,
      field(t.awardRank(AWARD_RANK_MAX), this.#rank),
      note,
      this.#error,
      actions,
    ]) {
      dialog.appendChild(node);
    }
    frameDialog(dialog);
  }

  async #send(
    payload: { readonly award: string; readonly rank: number } | null
  ): Promise<void> {
    const target = this.#current;
    if (target === null || this.#busy) return;
    this.#busy = true;
    this.#save.disabled = true;
    this.#remove.disabled = true;
    this.#error.textContent = "";
    const result = await sendJson(
      `/api/studios/${encodeURIComponent(this.#studioId)}/collections/${encodeURIComponent(target.collectionId)}/entries/${encodeURIComponent(target.sketchId)}/award`,
      "PUT",
      payload ?? { award: null }
    );
    this.#busy = false;
    this.#save.disabled = false;
    this.#remove.disabled = false;
    if (!result.ok) {
      this.#error.textContent = result.message;
      return;
    }
    location.reload();
  }
}

function field(text: string, input: HTMLInputElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "app-field";
  label.appendChild(document.createTextNode(text));
  label.appendChild(input);
  return label;
}

/** そのコレクションで付けてある印と並び順 (同じ印が違う番号なら、先に見つけた方)。 */
function usedAwards(collection: Element | null): Map<string, number> {
  const used = new Map<string, number>();
  if (collection === null) return used;
  for (const button of collection.querySelectorAll<HTMLElement>(
    "[data-award-edit][data-award]"
  )) {
    const label = button.dataset.award ?? "";
    const rank = Number(button.dataset.awardRank);
    if (label !== "" && Number.isInteger(rank) && !used.has(label)) {
      used.set(label, rank);
    }
  }
  return used;
}

/** `root` の中の「印を付ける」ボタンを受け持つ。ダイアログは最初に押されたときに作る。 */
export function startAwardButtons(root: HTMLElement, studioId: string): void {
  let dialog: AwardDialog | null = null;
  root.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      "button[data-award-edit]"
    );
    if (!button) return;
    const { collectionId, sketchId } = button.dataset;
    if (collectionId === undefined || sketchId === undefined) return;
    dialog ??= new AwardDialog(studioId);
    const rank = Number(button.dataset.awardRank);
    dialog.open({
      collectionId,
      sketchId,
      title: button.dataset.sketchTitle ?? "",
      label: button.dataset.award ?? null,
      rank: Number.isInteger(rank) ? rank : null,
      used: usedAwards(button.closest("[data-collection]")),
    });
  });
}
