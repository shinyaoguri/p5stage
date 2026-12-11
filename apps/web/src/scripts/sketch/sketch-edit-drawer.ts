/**
 * エディタの「作品情報を編集」のドロワー (#541 / ADR 0083 → #712 / ADR 0110 決定 3)。
 * 器は `components/SketchEditDrawer.astro`。帯の「情報」の「編集」から開く。
 *
 * - 説明・タグ・AI の関与は D1 だけに置く (Gist には持たせない — ADR 0002)。作品ページは
 *   閲覧者ごとに変わらない HTML なので (ADR 0011)、書く場所はここ
 * - ライセンスは書く欄を持たない。すべての作品が CC BY 4.0 (ADR 0098)
 * - 題は帯の入力欄が書く場所のまま
 * - **保存した作品でだけ開く** (書き先の器がまだ無い)。保存前の案内は「情報」のパネルが出す
 *
 * 開き方は `popover="manual"` (ADR 0083 決定 3)。書いている途中にコードや作品をクリックしても
 * 閉じない。閉じるのは × と Esc で、送っている間はどちらも効かない。
 */

import "../../styles/button.css";
import "../../styles/dialog.css";
import "../../styles/drawer.css";
import "../../styles/sketch-drawer.css";

import {
  AI_INVOLVEMENTS,
  aiInvolvementDescription,
  aiInvolvementLabel,
  isAiInvolvement,
  type AiInvolvement,
} from "../../lib/sketches/ai-involvement";
import {
  LICENSE_SCOPE_NOTE,
  licenseAssetNote,
} from "../../lib/sketches/license";
import {
  normalizeDescription,
  SketchInputError,
} from "../../lib/sketches/sketch";
import { formatTagInput, parseTagInput } from "../../lib/sketches/tags";
import { exclusiveDrawer } from "../ui/drawer-exclusive";
import {
  AI_INVOLVEMENT_NOTE,
  EMPTY_SKETCH_INFO,
  RULES_NOTE,
  submitSketchInfo,
  type SketchInfo,
  type SketchInfoPanelOptions,
  type SketchInfoSubmitResult,
} from "./sketch-info";

/** 選択肢の「未指定」の値 (select は文字列しか持てない)。 */
const UNSPECIFIED_VALUE = "";

export interface SketchEditDrawerOptions extends SketchInfoPanelOptions {
  /** 作品が使っているアセットの数 (ライセンスの断り — #395)。開くたびに引く。 */
  getAssetCount(): number;
  /** 送れた。呼ぶ側 (「情報」のパネル) が見せる値を進める。 */
  onSaved(info: SketchInfo): void;
  /** 閉じた後にフォーカスを返す所 (帯の「情報」のボタン)。 */
  readonly opener: HTMLElement;
}

export class SketchEditDrawer {
  readonly #drawer: HTMLElement;
  readonly #options: SketchEditDrawerOptions;
  readonly #description: HTMLTextAreaElement;
  readonly #tags: HTMLInputElement;
  readonly #aiInvolvement: HTMLSelectElement;
  readonly #aiInvolvementHint: HTMLElement;
  readonly #licenseAssets: HTMLElement;
  readonly #error: HTMLElement;
  readonly #proceed: HTMLButtonElement;
  readonly #announceOpen: () => void;

  #info: SketchInfo = EMPTY_SKETCH_INFO;
  #frozen = false;
  #busy = false;

  constructor(drawer: HTMLElement, options: SketchEditDrawerOptions) {
    this.#drawer = drawer;
    this.#options = options;
    this.#description = this.#find<HTMLTextAreaElement>("#description-input");
    this.#tags = this.#find<HTMLInputElement>("#tags-input");
    this.#aiInvolvement = this.#find<HTMLSelectElement>(
      "#ai-involvement-select"
    );
    this.#aiInvolvementHint = this.#find("#ai-involvement-hint");
    this.#licenseAssets = this.#find("#license-assets-note");
    this.#error = this.#find("#sketch-info-error");
    this.#proceed = this.#find<HTMLButtonElement>("#sketch-info-confirm");
    this.#announceOpen = exclusiveDrawer(() => this.close());
    this.#buildControls();
  }

  get isOpen(): boolean {
    return this.#drawer.matches(":popover-open");
  }

  /** 説明・タグ・AI の関与。作品を開いたとき・別の作品に切り替えたときに渡される。 */
  setInfo(info: SketchInfo): void {
    this.#info = info;
    if (this.isOpen) this.#fill();
  }

  /** 凍結した作品か (ADR 0026)。凍結した作品はもう Gist に書けない。 */
  setFrozen(frozen: boolean): void {
    this.#frozen = frozen;
    this.#setBusy(this.#busy);
  }

  open(): void {
    this.#announceOpen();
    this.#fill();
    this.#setError(null);
    this.#setBusy(false);
    if (!this.isOpen) this.#drawer.showPopover();
    // フォーカスは必ず中へ移す。外に残すと Esc が届かず (manual の popover は自分では
    // 閉じない)、キーボードでは閉じられなくなる。
    this.#description.focus();
  }

  /** 閉じる。送っている間は閉じない (送った値と画面の値が食い違ったまま閉じるため)。 */
  close(): void {
    if (this.#busy || !this.isOpen) return;
    // 中にフォーカスが残ったまま隠すと、行き場を失って body へ落ちる。開いたボタンへ返す。
    // 保存を押した後は、押したボタンが送信中に無効になってフォーカスが body へ落ちている。
    // そのときも行き場が無いので同じく返す。
    const active = document.activeElement;
    const focusInside =
      active === null ||
      active === document.body ||
      this.#drawer.contains(active);
    this.#drawer.hidePopover();
    if (focusInside) this.#options.opener.focus();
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
    this.#find(".drawer-close").addEventListener("click", () => this.close());
    // manual の popover は Esc で閉じない。中で押された Esc だけを拾う (外で押された Esc は
    // エディタや他のパネルのもの)。
    this.#drawer.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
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
    this.#tags.addEventListener("keydown", (event) => {
      // 変換確定の Enter で送らない (日本語のタグを打っている最中に確定する)。
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      void this.#run();
    });
    this.#proceed.addEventListener("click", () => void this.#run());

    // AI の関与 (#458 / ADR 0071)。「未申告」はいつでも選び直せる値として先頭に置く。
    const choices: [value: string, label: string][] = [
      [UNSPECIFIED_VALUE, "未申告"],
      ...AI_INVOLVEMENTS.map((value): [string, string] => [
        value,
        aiInvolvementLabel(value),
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

    this.#find("#sketch-info-note").textContent = RULES_NOTE;
    this.#find("#license-scope-note").textContent =
      `p5stage の作品はすべて CC BY 4.0 (クレジットを残せば、外でも自由に使える) です。${LICENSE_SCOPE_NOTE}Gist の LICENSE ファイルにも CC BY 4.0 と書かれます (同じ名前のファイルは置き換わります)。`;
    this.#find("#ai-involvement-note").textContent = AI_INVOLVEMENT_NOTE;
  }

  #fill(): void {
    this.#description.value = this.#info.description;
    this.#tags.value = formatTagInput(this.#info.tags);
    this.#aiInvolvement.value = this.#info.aiInvolvement ?? UNSPECIFIED_VALUE;
    this.#renderAiInvolvementHint();
    // アセットを使っている作品にだけ、数と「他の人の素材は説明に出典とライセンスを」を添える
    // (#395)。出典を書くのは説明の欄。
    const note = licenseAssetNote(this.#options.getAssetCount());
    this.#licenseAssets.hidden = note === null;
    this.#licenseAssets.textContent = note ?? "";
  }

  /** 選んでいる段階の説明。未申告なら、選ばなくてよいことを言う。 */
  #renderAiInvolvementHint(): void {
    const value = this.#aiInvolvement.value;
    this.#aiInvolvementHint.textContent = this.#frozen
      ? "GitHub 上で Gist が削除されたため、AI の関与の申告は変えられません"
      : isAiInvolvement(value)
        ? aiInvolvementDescription(value)
        : "選ばなければ「未申告」と出ます";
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
    this.#proceed.textContent = busy ? "保存中…" : "保存";
    this.#description.disabled = busy;
    this.#tags.disabled = busy;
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
        description: normalizeDescription(this.#description.value),
        tags: parseTagInput(this.#tags.value),
        aiInvolvement: this.#chosenAiInvolvement(),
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
    this.#options.onSaved(info);
    this.close();
  }
}
