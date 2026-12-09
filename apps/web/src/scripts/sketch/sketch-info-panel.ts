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
 *
 * **ライセンスもここで変える** (#289 / ADR 0044)。説明・タグとは別のエンドポイントへ送るが
 * (Gist の `LICENSE` も書き換え、派生の縛りも確かめるエンドポイント)、作者から見れば同じ
 * 「作品について決めること」なので、ダイアログは 1 つにして「保存」1 回で両方を送る。
 * 選べる先はサーバが系譜から求めたもの (`LicenseState.options`) だけを出し、縛りで
 * 固定されているときは理由を添えて選ばせない。
 *
 * **AI の関与の申告もここで選ぶ** (#458 / ADR 0071)。作者の自己申告で、選ばなければ
 * 「未申告」のまま。説明・タグと同じ PATCH で D1 へ送り、変えたときだけページ側が Gist の
 * タイトルファイルを書き直させる。既定値も催促も持たない。
 */

import "../../styles/dialog.css";
import { frameDialog } from "../ui/dialog-frame";

import {
  AI_INVOLVEMENTS,
  aiInvolvementDescription,
  aiInvolvementLabel,
  isAiInvolvement,
  type AiInvolvement,
} from "../../lib/sketches/ai-involvement";
import {
  isLicense,
  licenseOptionLabel,
  licenseShortName,
  type License,
} from "../../lib/sketches/license";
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
import { focusMenuOpener, makeMenuItem } from "../ui/menu";
import {
  AUTHOR_LICENSE_FILE_NOTE,
  LICENSE_SCOPE_NOTE,
  licenseHint,
  licenseLockReason,
  type LicenseState,
} from "./license-change";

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
  /** AI の関与の申告。null は「未申告」。 */
  readonly aiInvolvement: AiInvolvement | null;
}

export const EMPTY_SKETCH_INFO: SketchInfo = {
  description: "",
  tags: [],
  aiInvolvement: null,
};

/** AI の関与の欄に常に添える断り。 */
export const AI_INVOLVEMENT_NOTE =
  "作者の申告として作品ページと Gist の見出しのファイルに出ます。p5stage は確かめません。";

/** 凍結した作品のライセンス欄に添える理由。 */
const FROZEN_LICENSE_HINT =
  "GitHub 上で Gist が削除されたため、ライセンスは変えられません";

/** 選択肢の「未指定」の値 (select は文字列しか持てない)。 */
const UNSPECIFIED_VALUE = "";

export interface SketchInfoPanelOptions {
  /**
   * 書き替えが確定した。**成功なら null、失敗なら見せる文言**を返す。
   *
   * 通信はページ側が持つ (`AdoptPanel` と同じ形)。ここは入力を整えて結果を
   * 出し分けるだけ。
   */
  onSave(info: SketchInfo, previous: SketchInfo): Promise<string | null>;
  /**
   * ライセンスを変える (#289)。**成功なら変えた後の状態、失敗なら見せる文言**を返す。
   *
   * 説明・タグとは別のエンドポイント (`PUT .../license`) へ送る。Gist にも書き、派生の縛りも
   * 確かめるエンドポイントなので、メタデータの PATCH には混ぜない (ADR 0044 の実装時の注記)。
   * ダイアログの「保存」1 回で、変えたときだけこちらも呼ぶ。
   */
  onSaveLicense(license: License): Promise<LicenseState | string>;
  /** 保存前の作品が、保存したときに受け取るライセンス (設定の既定)。 */
  getDefaultLicense(): License;
}

/** 「保存」1 回で送るもの。 */
export interface SketchInfoSubmission {
  readonly info: SketchInfo;
  /** 開いたときの情報。変えたものを見分けるのに使う (AI の関与の申告)。 */
  readonly previous: SketchInfo;
  /** 選び直したライセンス。変えていなければ null (送らない)。 */
  readonly license: License | null;
}

/**
 * 「保存」の結果。`licenseState` はライセンスを変えられたときの新しい状態 (送らなかった・
 * 断られたなら null)。説明とタグが断られても、ライセンスが通っていればここに載る。
 */
export type SketchInfoSubmitResult =
  | { readonly ok: true; readonly licenseState: LicenseState | null }
  | {
      readonly ok: false;
      readonly message: string;
      readonly licenseState: LicenseState | null;
    };

/**
 * 説明・タグとライセンスを送る。**ライセンスを先に送る。**
 *
 * ライセンスは Gist へ書く分だけ断られやすい (規約への同意・GitHub に届かない) ので、
 * 断られたら説明とタグも送らずにその場で直させる。逆の順だと、説明とタグだけ書けて
 * ライセンスが断られた半端な状態を作る。
 */
export async function submitSketchInfo(
  submission: SketchInfoSubmission,
  send: Pick<SketchInfoPanelOptions, "onSave" | "onSaveLicense">
): Promise<SketchInfoSubmitResult> {
  let licenseState: LicenseState | null = null;
  if (submission.license !== null) {
    const result = await send.onSaveLicense(submission.license);
    if (typeof result === "string") {
      return { ok: false, message: result, licenseState: null };
    }
    licenseState = result;
  }

  const failure = await send.onSave(submission.info, submission.previous);
  return failure === null
    ? { ok: true, licenseState }
    : { ok: false, message: failure, licenseState };
}

export class SketchInfoPanel {
  readonly #onSave: SketchInfoPanelOptions["onSave"];
  readonly #onSaveLicense: SketchInfoPanelOptions["onSaveLicense"];
  readonly #getDefaultLicense: SketchInfoPanelOptions["getDefaultLicense"];
  readonly #button: HTMLButtonElement;
  readonly #dialog: HTMLDialogElement;
  readonly #description: HTMLTextAreaElement;
  readonly #tags: HTMLInputElement;
  readonly #license: HTMLSelectElement;
  readonly #licenseHint: HTMLSpanElement;
  readonly #aiInvolvement: HTMLSelectElement;
  readonly #aiInvolvementHint: HTMLSpanElement;
  readonly #note: HTMLParagraphElement;
  readonly #error: HTMLParagraphElement;
  readonly #proceed: HTMLButtonElement;
  #info: SketchInfo = EMPTY_SKETCH_INFO;
  /** 今のライセンスと変えられる先。保存前・読めなかったときは null。 */
  #licenseState: LicenseState | null = null;
  readonly #cancel: HTMLButtonElement;
  #saved = false;
  #frozen = false;
  #busy = false;
  /** ライセンスの欄を選べない (保存前・凍結・固定・読めない)。`#renderLicense` が決める。 */
  #licenseLocked = true;

  constructor(host: HTMLElement, options: SketchInfoPanelOptions) {
    this.#onSave = options.onSave;
    this.#onSaveLicense = options.onSaveLicense;
    this.#getDefaultLicense = options.getDefaultLicense;

    this.#description = document.createElement("textarea");
    this.#tags = document.createElement("input");
    this.#license = document.createElement("select");
    this.#licenseHint = document.createElement("span");
    this.#aiInvolvement = document.createElement("select");
    this.#aiInvolvementHint = document.createElement("span");
    this.#note = document.createElement("p");
    this.#error = document.createElement("p");
    this.#proceed = document.createElement("button");
    this.#cancel = document.createElement("button");
    this.#dialog = this.#buildDialog();

    this.#button = makeMenuItem({
      id: "sketch-info",
      icon: "tag",
      label: "作品の情報",
      onClick: () => this.#open(),
    });

    // 開くボタンは作品メニューの中 (#87 の段階 3)。器に残るのは尋ねるダイアログだけ。
    host.appendChild(this.#dialog);
  }

  /** 作品メニューへ差す項目 (開くボタン)。 */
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
    this.#info = {
      description: info.description,
      tags: [...info.tags],
      aiInvolvement: info.aiInvolvement,
    };
  }

  /**
   * 今のライセンスと変えられる先 (#289)。作品を開いたとき・保存で器ができたとき・
   * 別の作品に切り替えたときに渡される。保存前の作品は null。
   */
  setLicense(state: LicenseState | null): void {
    this.#licenseState =
      state === null
        ? null
        : {
            license: state.license,
            options: [...state.options],
            authorLicenseFile: state.authorLicenseFile === true,
          };
  }

  /** 凍結した作品か (ADR 0026)。凍結した作品はもう Gist に書けず、ライセンスも変えられない。 */
  setFrozen(frozen: boolean): void {
    this.#frozen = frozen;
  }

  /**
   * ダイアログを開く。作品メニューの項目のほか、未指定のライセンスを選ぶ促し
   * (トーストの操作) からも開く (#289)。
   */
  open(): void {
    this.#open();
  }

  #open(): void {
    this.#description.value = this.#info.description;
    this.#tags.value = formatTagInput(this.#info.tags);
    // 書き先が無ければ、開いた先で理由を読ませて書かせない。
    this.#description.disabled = !this.#saved;
    this.#tags.disabled = !this.#saved;
    this.#aiInvolvement.value = this.#info.aiInvolvement ?? UNSPECIFIED_VALUE;
    this.#aiInvolvement.disabled = this.#aiInvolvementLocked();
    this.#aiInvolvementHint.textContent = this.#aiInvolvementHintFor(
      this.#aiInvolvement.value
    );
    this.#proceed.disabled = !this.#saved;
    this.#note.textContent = this.#saved ? RULES_NOTE : UNSAVED_NOTE;
    this.#renderLicense();
    this.#setError(null);
    this.#dialog.showModal();
    if (this.#saved) this.#description.focus();
  }

  /**
   * ライセンスの欄を今の状態で組み直す。
   *
   * 選べないとき (保存前・凍結・縛りで固定・範囲が読めない) は無効にして、**理由を
   * 欄のすぐ下に書く**。無効の select だけでは、なぜ変えられないのか分からない。
   */
  #renderLicense(): void {
    const select = this.#license;
    select.replaceChildren();
    const state = this.#licenseState;

    if (!this.#saved || state === null) {
      // 保存前は、保存したときに入る値 (設定の既定) を見せる。開いてみて「何で
      // 作られるのか」が分かるように。
      const fallback = this.#getDefaultLicense();
      select.appendChild(this.#option(fallback));
      select.value = fallback;
      this.#licenseLocked = true;
      select.disabled = true;
      this.#licenseHint.textContent = this.#saved
        ? "ライセンスを読み込めませんでした。開き直してください"
        : `保存すると設定の既定 (${licenseShortName(fallback)}) になります。保存した後にここで変えられます`;
      return;
    }

    if (state.license === null) {
      // 未指定は「選び直せる値」ではない (未指定へは戻せない — 決定 5)。今の姿として
      // 先頭に出すだけで、選べないようにしておく。
      const unspecified = document.createElement("option");
      unspecified.value = UNSPECIFIED_VALUE;
      unspecified.textContent = "未指定 (選んでください)";
      unspecified.disabled = true;
      select.appendChild(unspecified);
    } else if (!state.options.includes(state.license)) {
      // 今の値が範囲の外 (起きないはずだが、応答と食い違っても今の値は見せる)。
      const current = this.#option(state.license);
      current.disabled = true;
      select.appendChild(current);
    }
    for (const license of state.options) {
      select.appendChild(this.#option(license));
    }
    select.value = state.license ?? UNSPECIFIED_VALUE;

    const lock = this.#frozen ? FROZEN_LICENSE_HINT : licenseLockReason(state);
    this.#licenseLocked = lock !== null;
    select.disabled = this.#licenseLocked;
    this.#licenseHint.textContent = lock ?? this.#hintFor(select.value);
  }

  /**
   * 選んでいる値の説明。未指定なら選ぶよう促す。
   *
   * 未指定でも、Gist に作者自身のライセンスのファイルがあるなら促さない (ADR 0044 の
   * 実装時の注記)。その作品はもう条件を持っているので、ここで選ぶとそのファイルが
   * p5stage の LICENSE に置き換わることだけを言う。
   */
  #hintFor(value: string): string {
    if (isLicense(value)) return licenseHint(value);
    return this.#licenseState?.authorLicenseFile === true
      ? AUTHOR_LICENSE_FILE_NOTE
      : "ライセンスがまだありません。p5stage の外で再利用してよい条件を選んでください";
  }

  #option(license: License): HTMLOptionElement {
    const option = document.createElement("option");
    option.value = license;
    option.textContent = licenseOptionLabel(license);
    return option;
  }

  /** 選び直したライセンス。変えていなければ null。 */
  #chosenLicense(): License | null {
    if (this.#licenseLocked) return null;
    const value = this.#license.value;
    if (!isLicense(value)) return null;
    return value === this.#licenseState?.license ? null : value;
  }

  /** AI の関与の欄を選べないか。書き先が無い・凍結した作品 (Gist に写せない) は選べない。 */
  #aiInvolvementLocked(): boolean {
    return !this.#saved || this.#frozen;
  }

  /** 選んでいる段階の説明。未申告なら、選ばなくてよいことを言う。 */
  #aiInvolvementHintFor(value: string): string {
    if (this.#frozen) {
      return "GitHub 上で Gist が削除されたため、AI の関与の申告は変えられません";
    }
    return isAiInvolvement(value)
      ? aiInvolvementDescription(value)
      : "選ばなければ「未申告」と出ます";
  }

  /** 選んでいる AI の関与の申告。選べないときは開いたときの値のまま。 */
  #chosenAiInvolvement(): AiInvolvement | null {
    if (this.#aiInvolvementLocked()) return this.#info.aiInvolvement;
    const value = this.#aiInvolvement.value;
    return isAiInvolvement(value) ? value : null;
  }

  #setError(message: string | null): void {
    this.#error.textContent = message ?? "";
  }

  /**
   * 送っている間は入力も閉じるボタンも止める。
   *
   * 送った後に打ち替えられると、画面の値と送った値が食い違ったまま閉じる。途中で
   * 閉じられると、ライセンスだけ通って説明とタグが送られない半端な状態を見せずに終わる。
   */
  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#proceed.disabled = busy;
    this.#proceed.textContent = busy ? "保存中…" : "保存";
    this.#cancel.disabled = busy;
    this.#description.disabled = busy || !this.#saved;
    this.#tags.disabled = busy || !this.#saved;
    this.#license.disabled = busy || this.#licenseLocked;
    this.#aiInvolvement.disabled = busy || this.#aiInvolvementLocked();
  }

  /**
   * 書き替えを送る。
   *
   * 形の検査はここでも通す (`normalizeDescription` / `parseTagInput`)。サーバも
   * 同じ規則で見るが、サーバへ送る前に直せる方が速い — 規則そのものは 1 か所
   * (`lib/sketches/`) にあるので、2 度見ても食い違わない。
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
        { info, previous: this.#info, license: this.#chosenLicense() },
        { onSave: this.#onSave, onSaveLicense: this.#onSaveLicense }
      );
    } finally {
      this.#setBusy(false);
    }
    // 説明とタグが断られても、通ったライセンスは今の値として持ち直す。もう一度
    // 「保存」を押しても二重には送らない。
    if (result.licenseState !== null) {
      this.setLicense(result.licenseState);
      this.#renderLicense();
    }
    if (!result.ok) {
      // 失敗したらダイアログを閉じない。打ち直しがその場でできる。
      this.#setError(result.message);
      return;
    }
    this.#info = info;
    this.#dialog.close();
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

    // ライセンス (#289 / ADR 0044)。選択肢と選べるかどうかは開くたびに決まる
    // (`#renderLicense`)。説明は選び直すたびに変わる。
    const licenseLabel = document.createElement("label");
    // 上の但し書き (説明とタグの決まり) とは別の話なので、間を空ける。
    licenseLabel.className = "app-field app-field-separated";
    licenseLabel.textContent = "ライセンス";
    this.#license.id = "license-select";
    this.#license.addEventListener("change", () => {
      this.#licenseHint.textContent = this.#hintFor(this.#license.value);
    });
    this.#licenseHint.className = "app-field-hint";
    this.#licenseHint.id = "license-hint";
    licenseLabel.appendChild(this.#license);
    licenseLabel.appendChild(this.#licenseHint);

    // 対象の断り (決定 2) と、Gist に書き写すこと。選ぶ画面には必ず出す。
    const licenseNote = document.createElement("p");
    licenseNote.className = "app-note";
    licenseNote.id = "license-scope-note";
    licenseNote.textContent = `${LICENSE_SCOPE_NOTE}選んだライセンスは Gist の LICENSE ファイルにも書かれます (同じ名前のファイルは置き換わります)。`;

    // AI の関与の申告 (#458 / ADR 0071)。「未申告」はいつでも選び直せる値として先頭に置く
    // (ライセンスと違い、申告を取り下げることもできる)。
    const aiLabel = document.createElement("label");
    aiLabel.className = "app-field app-field-separated";
    aiLabel.textContent = "AI の関与";
    this.#aiInvolvement.id = "ai-involvement-select";
    const undeclared = document.createElement("option");
    undeclared.value = UNSPECIFIED_VALUE;
    undeclared.textContent = "未申告";
    this.#aiInvolvement.appendChild(undeclared);
    for (const value of AI_INVOLVEMENTS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = aiInvolvementLabel(value);
      this.#aiInvolvement.appendChild(option);
    }
    this.#aiInvolvement.addEventListener("change", () => {
      this.#aiInvolvementHint.textContent = this.#aiInvolvementHintFor(
        this.#aiInvolvement.value
      );
    });
    this.#aiInvolvementHint.className = "app-field-hint";
    this.#aiInvolvementHint.id = "ai-involvement-hint";
    aiLabel.appendChild(this.#aiInvolvement);
    aiLabel.appendChild(this.#aiInvolvementHint);

    const aiNote = document.createElement("p");
    aiNote.className = "app-note";
    aiNote.id = "ai-involvement-note";
    aiNote.textContent = AI_INVOLVEMENT_NOTE;

    // 文面は開くたびに決まる (書き先があるかで変わる — `#open`)。
    this.#note.className = "app-note";
    this.#note.id = "sketch-info-note";

    this.#error.className = "app-dialog-error";
    this.#error.setAttribute("role", "alert");
    this.#error.id = "sketch-info-error";

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";

    const cancel = this.#cancel;
    cancel.type = "button";
    cancel.className = "button";
    cancel.textContent = "やめる";
    cancel.addEventListener("click", () => {
      if (!this.#busy) dialog.close();
    });
    // Esc も送り終えるまでは閉じさせない (`#setBusy` の理由と同じ)。
    dialog.addEventListener("cancel", (event) => {
      if (this.#busy) event.preventDefault();
    });
    // 閉じたときにフォーカスの行き場が無ければ、開くボタン (作品メニュー) へ戻す。
    // 未指定のライセンスの促し (トーストの操作) から開くと、開いたボタンはもう消えていて、
    // ダイアログが戻そうとする先が無い (フォーカスが body へ落ちる)。
    dialog.addEventListener("close", () => {
      const active = document.activeElement;
      if (active === null || active === document.body) {
        focusMenuOpener(this.#button);
      }
    });

    this.#proceed.type = "button";
    this.#proceed.id = "sketch-info-confirm";
    this.#proceed.className = "button button-primary app-dialog-proceed";
    this.#proceed.textContent = "保存";
    this.#proceed.addEventListener("click", () => void this.#run());

    for (const node of [cancel, this.#proceed]) actions.appendChild(node);
    for (const node of [
      heading,
      descriptionLabel,
      tagsLabel,
      this.#note,
      licenseLabel,
      licenseNote,
      aiLabel,
      aiNote,
      this.#error,
      actions,
    ]) {
      dialog.appendChild(node);
    }
    frameDialog(dialog);
    return dialog;
  }
}
