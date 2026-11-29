/**
 * 作品の情報 (説明とタグ) を書く導線 (Phase 5 / #85)。
 *
 * どちらも作品を見つけてもらうための情報で、置き場は D1 だけ (Gist には持たせない —
 * ADR 0002)。説明は作品ページに出て、検索の索引 (FTS5 — ADR 0020) にも入る。
 * タグを付けた作品は `/tags/<tag>` に並ぶ。
 *
 * 書く場所をここ (エディタ) に置いたのは、作品ページが**閲覧者ごとに変わらない
 * HTML** でなければならないため (エッジキャッシュ越しに配られる — ADR 0011)。
 *
 * **名前 (タイトル) はここに入れない。** 画面上部の入力欄が常に持っている (#41 の 3)。
 *
 * タグはカンマ区切りの 1 行で尋ねる。タグ 1 つずつに入力欄を出す形は、5 個までの
 * 短い並びには重い。
 *
 * **未保存の作品には書けない。** 置き場は D1 で、器ができるまで書き先が無い
 * (`SavePanel` の初回保存より前)。開いた先で理由を読ませる。
 */

import "../../styles/dialog.css";

import {
  DESCRIPTION_MAX_LENGTH,
  normalizeDescription,
  SketchInputError,
} from "../../lib/sketches/sketch";
import {
  formatTagInput,
  parseTagInput,
  TAGS_MAX_COUNT,
  TAG_MAX_LENGTH,
} from "../../lib/sketches/tags";
import { makeMenuItem } from "../ui/menu";

/** 書けるものの説明 (保存済みの作品を開いているとき)。 */
const RULES_NOTE = `説明は ${DESCRIPTION_MAX_LENGTH} 文字まで。タグは ${TAGS_MAX_COUNT} 個まで、1 つ ${TAG_MAX_LENGTH} 文字まで。大文字は小文字に、語の間の空白は - になります。公開している作品はタグの一覧ページに並び、説明とタグで検索できます。`;

/**
 * まだ書き先が無いときの説明。
 *
 * **ボタン自体は押せるままにする。** 押せないボタンはマウスだけの人に理由を
 * 伝えられず (操作列のボタンは `title` = 名前と決めてある — `makeToolbarButton`)、
 * 「押しても何も起きない」に見える。開いて理由を読ませる方が短い。
 */
const UNSAVED_NOTE =
  "この作品はまだ保存されていません。説明とタグの置き場は保存した作品なので、先に保存してください。";

/** 作品の情報。名前は含めない (画面上部の入力欄が持つ)。 */
export interface SketchInfo {
  readonly description: string;
  readonly tags: readonly string[];
}

export const EMPTY_SKETCH_INFO: SketchInfo = { description: "", tags: [] };

export interface SketchInfoPanelOptions {
  /**
   * 書き替えが確定した。**成功なら null、失敗なら見せる文言**を返す。
   *
   * 通信はページ側が持つ (`AdoptPanel` と同じ形)。ここは入力を整えて結果を
   * 出し分けるだけ。
   */
  onSave(info: SketchInfo): Promise<string | null>;
}

export class SketchInfoPanel {
  readonly #onSave: SketchInfoPanelOptions["onSave"];
  readonly #button: HTMLButtonElement;
  readonly #dialog: HTMLDialogElement;
  readonly #description: HTMLTextAreaElement;
  readonly #tags: HTMLInputElement;
  readonly #note: HTMLParagraphElement;
  readonly #error: HTMLParagraphElement;
  readonly #proceed: HTMLButtonElement;
  #info: SketchInfo = EMPTY_SKETCH_INFO;
  #saved = false;
  #busy = false;

  constructor(host: HTMLElement, options: SketchInfoPanelOptions) {
    this.#onSave = options.onSave;

    this.#description = document.createElement("textarea");
    this.#tags = document.createElement("input");
    this.#note = document.createElement("p");
    this.#error = document.createElement("p");
    this.#proceed = document.createElement("button");
    this.#dialog = this.#buildDialog();

    this.#button = makeMenuItem({
      id: "sketch-info",
      icon: "tag",
      label: "作品の情報",
      onClick: () => this.#open(),
    });

    // 開く口は作品メニューの中 (#87 の段階 3)。器に残るのは尋ねる面だけ。
    host.appendChild(this.#dialog);
  }

  /** 作品メニューへ差す項目 (開く口)。 */
  get menuItem(): HTMLButtonElement {
    return this.#button;
  }

  /**
   * 書き先 (器) があるかどうか。保存の状態が変わるたびにページから呼ばれる。
   *
   * 情報と分けてあるのは、**保存で説明やタグが変わるわけではない**ため。ここで
   * 一緒に渡させると、保存のたびに呼び出し側が「今の情報」を作り直すことになる。
   */
  setSaved(saved: boolean): void {
    this.#saved = saved;
  }

  /** 今の情報。作品を開いたとき・別の作品に切り替えたときに渡される。 */
  setInfo(info: SketchInfo): void {
    this.#info = { description: info.description, tags: [...info.tags] };
  }

  #open(): void {
    this.#description.value = this.#info.description;
    this.#tags.value = formatTagInput(this.#info.tags);
    // 書き先が無ければ、開いた先で理由を読ませて書かせない。
    this.#description.disabled = !this.#saved;
    this.#tags.disabled = !this.#saved;
    this.#proceed.disabled = !this.#saved;
    this.#note.textContent = this.#saved ? RULES_NOTE : UNSAVED_NOTE;
    this.#setError(null);
    this.#dialog.showModal();
    if (this.#saved) this.#description.focus();
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#proceed.disabled = busy;
    this.#proceed.textContent = busy ? "保存中…" : "保存";
  }

  /**
   * 書き替えを送る。
   *
   * 形の検査はここでも通す (`normalizeDescription` / `parseTagInput`)。サーバも
   * 同じ規則で見るが、往復する前に直せる方が速い — 規則そのものは 1 か所
   * (`lib/sketches/`) にあるので、2 度見ても食い違わない。
   */
  async #run(): Promise<void> {
    if (this.#busy) return;

    let info: SketchInfo;
    try {
      info = {
        description: normalizeDescription(this.#description.value),
        tags: parseTagInput(this.#tags.value),
      };
    } catch (error) {
      if (!(error instanceof SketchInputError)) throw error;
      this.#setError(error.message);
      return;
    }

    this.#setBusy(true);
    this.#setError(null);
    try {
      const failure = await this.#onSave(info);
      if (failure !== null) {
        // 失敗したらダイアログを閉じない。打ち直しがその場でできる。
        this.#setError(failure);
        return;
      }
      this.#info = info;
      this.#dialog.close();
    } finally {
      this.#setBusy(false);
    }
  }

  #buildDialog(): HTMLDialogElement {
    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog";
    dialog.id = "sketch-info-dialog";

    const heading = document.createElement("h2");
    heading.textContent = "作品の情報";

    const descriptionLabel = document.createElement("label");
    descriptionLabel.className = "app-field";
    descriptionLabel.textContent = "説明";
    this.#description.id = "description-input";
    this.#description.rows = 5;
    this.#description.maxLength = DESCRIPTION_MAX_LENGTH;
    this.#description.placeholder = "どんな作品か、操作の仕方など";
    this.#description.addEventListener("keydown", (event) => {
      // 説明は改行を持てるので、Enter は改行のまま。⌘/Ctrl+Enter で送る
      // (エディタの実行と同じ手つき)。変換確定の Enter では送らない。
      if (event.key !== "Enter" || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      void this.#run();
    });
    descriptionLabel.appendChild(this.#description);

    const tagsLabel = document.createElement("label");
    tagsLabel.className = "app-field";
    tagsLabel.textContent = "タグ (カンマ区切り)";
    this.#tags.type = "text";
    this.#tags.id = "tags-input";
    this.#tags.placeholder = "generative, 3d, 実験";
    this.#tags.autocomplete = "off";
    this.#tags.spellcheck = false;
    this.#tags.addEventListener("keydown", (event) => {
      // 変換確定の Enter で送らない (日本語のタグを打っている最中に確定する)。
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      void this.#run();
    });
    tagsLabel.appendChild(this.#tags);

    // 文面は開くたびに決まる (書き先があるかで変わる — `#open`)。
    this.#note.className = "app-note";
    this.#note.id = "sketch-info-note";

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");
    this.#error.id = "sketch-info-error";

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "やめる";
    cancel.addEventListener("click", () => dialog.close());

    this.#proceed.type = "button";
    this.#proceed.id = "sketch-info-confirm";
    this.#proceed.className = "app-dialog-proceed";
    this.#proceed.textContent = "保存";
    this.#proceed.addEventListener("click", () => void this.#run());

    for (const node of [cancel, this.#proceed]) actions.appendChild(node);
    for (const node of [
      heading,
      descriptionLabel,
      tagsLabel,
      this.#note,
      this.#error,
      actions,
    ]) {
      dialog.appendChild(node);
    }
    return dialog;
  }
}
