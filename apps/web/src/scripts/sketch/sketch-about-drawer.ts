/**
 * エディタの「作品について」ドロワー (#541 / ADR 0083)。
 *
 * 作品ページと同じ部品 (`components/SketchAboutDrawer.astro`) を、エディタでは作者が直せる形で
 * 使う。行の並び・見出し・表記は作品ページと同じ `lib/sketches/sketch-about.ts` から引き、
 * 直せる行 (公開範囲・ライセンス・AI の関与) は同じ位置に書く欄を置く。説明とタグは頭の節。
 *
 * 以前のモーダル「作品の情報」(`SketchInfoPanel`) の役目をそのまま引き継ぐ:
 *
 * - 説明・タグ・AI の関与は D1 だけに置く (Gist には持たせない — ADR 0002)。作品ページは
 *   閲覧者ごとに変わらない HTML なので (ADR 0011)、書く場所はここ
 * - ライセンスは別のエンドポイントへ送るが (Gist の `LICENSE` も書く — ADR 0044)、「保存」
 *   1 回で両方を送る。**ライセンスを先に送る** (`submitSketchInfo`)
 * - **未保存の作品には書けない** (書き先の器がまだ無い)。欄を止めて理由を読ませる
 * - 題は帯の入力欄が書く場所のまま。ここはその値を見せるだけ
 *
 * 開き方は `popover="manual"` (ADR 0083 決定 3)。書いている途中にコードや作品をクリックしても
 * 閉じない。閉じるのは × と Esc で、送っている間はどちらも効かない。
 */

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
import { sketchPermalink } from "../../lib/sketches/content";
import {
  moderationHoldNote,
  type ModerationHold,
} from "../../lib/moderation/report";
import type { ListingHold } from "../../lib/sketches/fingerprint";
import {
  isLicense,
  licenseShortName,
  type License,
} from "../../lib/sketches/license";
import {
  normalizeDescription,
  SketchInputError,
  type Visibility,
} from "../../lib/sketches/sketch";
import {
  SKETCH_ABOUT_HEADING,
  sketchByline,
  sketchFacts,
  listingHoldNote,
  UNLISTED_NOTE,
  type SketchAbout,
  type SketchAboutParent,
  type SketchFact,
} from "../../lib/sketches/sketch-about";
import { formatDateTime } from "../../lib/time/date-time";
import { formatTagInput, parseTagInput } from "../../lib/sketches/tags";
import { exclusiveDrawer } from "../ui/drawer-exclusive";
import { focusMenuOpener, makeMenuItem } from "../ui/menu";
import {
  AUTHOR_LICENSE_FILE_NOTE,
  LICENSE_SCOPE_NOTE,
  licenseAssetNote,
  licenseHint,
  licenseLockReason,
  type LicenseState,
} from "./license-change";
import { appendLicenseOptions, licenseOption } from "./license-select";
import {
  AI_INVOLVEMENT_NOTE,
  EMPTY_SKETCH_INFO,
  RULES_NOTE,
  submitSketchInfo,
  UNSAVED_NOTE,
  type SketchInfo,
  type SketchInfoPanelOptions,
  type SketchInfoSubmitResult,
} from "./sketch-info";
import { visibilityMenuLabel } from "./visibility-change";

/** 凍結した作品のライセンス欄に添える理由。 */
const FROZEN_LICENSE_HINT =
  "GitHub 上で Gist が削除されたため、ライセンスは変えられません";

/** 選択肢の「未指定」の値 (select は文字列しか持てない)。 */
const UNSPECIFIED_VALUE = "";

/** 作品の行のうち、開いた作品の応答から来るもの (保存前の作品は null)。 */
export interface SketchAboutSource {
  readonly ownerLogin: string | null;
  readonly updatedAt: number | null;
  readonly parent: SketchAboutParent | null;
}

export interface SketchAboutDrawerOptions extends SketchInfoPanelOptions {
  /** 保存前の作品の公開範囲 (保存したときに受け取る設定の既定)。 */
  getDefaultVisibility(): Visibility;
  /** 作品が使っているアセットの数 (ライセンス欄の断り — #395)。開くたびに引く。 */
  getAssetCount(): number;
  /** 公開範囲を今と反対側へ変える (確認から送信までページ側が持つ)。 */
  onChangeVisibility(): void;
  /** 作品を消す (確認から送信までページ側が持つ)。 */
  onDelete(): void;
}

export class SketchAboutDrawer {
  readonly #drawer: HTMLElement;
  readonly #options: SketchAboutDrawerOptions;
  readonly #button: HTMLButtonElement;
  readonly #title: HTMLElement;
  readonly #byline: HTMLElement;
  readonly #notes: HTMLDetailsElement;
  readonly #facts: HTMLElement;
  readonly #description: HTMLTextAreaElement;
  readonly #tags: HTMLInputElement;
  readonly #note: HTMLElement;
  readonly #error: HTMLElement;
  readonly #proceed: HTMLButtonElement;
  readonly #own: HTMLElement | null;
  readonly #gistLink: HTMLAnchorElement | null;
  readonly #pageLink: HTMLAnchorElement | null;
  readonly #danger: HTMLElement | null;
  readonly #license = document.createElement("select");
  readonly #licenseHint = document.createElement("span");
  readonly #licenseAssets = document.createElement("span");
  readonly #aiInvolvement = document.createElement("select");
  readonly #aiInvolvementHint = document.createElement("span");
  readonly #visibilityButton = document.createElement("button");
  readonly #announceOpen: () => void;

  #info: SketchInfo = EMPTY_SKETCH_INFO;
  /** 今のライセンスと変えられる先。保存前・読めなかったときは null。 */
  #licenseState: LicenseState | null = null;
  #source: SketchAboutSource = {
    ownerLogin: null,
    updatedAt: null,
    parent: null,
  };
  #visibility: Visibility | null = null;
  /** 一覧に載せない理由 (#551)。持ち主への応答にしか来ない。 */
  #listingHold: ListingHold | null = null;
  /** 運営の処分 (#451)。持ち主への応答にしか来ない。保存では動かない。 */
  #moderationHold: ModerationHold | null = null;
  #saved = false;
  #frozen = false;
  #busy = false;
  /** ライセンスの欄を選べない (保存前・凍結・固定・読めない)。`#renderLicense` が決める。 */
  #licenseLocked = true;

  constructor(drawer: HTMLElement, options: SketchAboutDrawerOptions) {
    this.#drawer = drawer;
    this.#options = options;
    this.#title = this.#find("#sketch-about-title");
    this.#byline = this.#find("#sketch-about-byline");
    this.#notes = this.#find<HTMLDetailsElement>("#sketch-about-notes");
    this.#facts = this.#find("#sketch-about-facts");
    this.#description = this.#find<HTMLTextAreaElement>("#description-input");
    this.#tags = this.#find<HTMLInputElement>("#tags-input");
    this.#note = this.#find("#sketch-info-note");
    this.#error = this.#find("#sketch-info-error");
    this.#proceed = this.#find<HTMLButtonElement>("#sketch-info-confirm");
    this.#own = drawer.querySelector("#sketch-own");
    this.#gistLink = drawer.querySelector("#sketch-gist");
    this.#pageLink = drawer.querySelector("#sketch-page-link");
    this.#danger = drawer.querySelector("#sketch-danger");

    this.#button = makeMenuItem({
      id: "sketch-info-open",
      icon: "tag",
      label: SKETCH_ABOUT_HEADING,
      onClick: () => this.open(),
    });

    this.#announceOpen = exclusiveDrawer(() => this.close());
    this.#buildControls();
  }

  /** 作品メニューへ差す項目 (開くボタン)。 */
  get menuItem(): HTMLButtonElement {
    return this.#button;
  }

  /** 開いているか。 */
  get isOpen(): boolean {
    return this.#drawer.matches(":popover-open");
  }

  /** 書き先 (器) があるかどうか。保存の状態が変わるたびにページから呼ばれる。 */
  setSaved(saved: boolean): void {
    if (this.#saved === saved) return;
    this.#saved = saved;
    this.#renderOwn();
    this.#renderFacts();
  }

  /** 説明・タグ・AI の関与。作品を開いたとき・別の作品に切り替えたときに渡される。 */
  setInfo(info: SketchInfo): void {
    this.#info = {
      description: info.description,
      tags: [...info.tags],
      aiInvolvement: info.aiInvolvement,
    };
    this.#aiInvolvement.value = info.aiInvolvement ?? UNSPECIFIED_VALUE;
    this.#renderFacts();
  }

  /** 今のライセンスと変えられる先 (#289)。保存前の作品は null。 */
  setLicense(state: LicenseState | null): void {
    this.#licenseState =
      state === null
        ? null
        : {
            license: state.license,
            options: [...state.options],
            authorLicenseFile: state.authorLicenseFile === true,
          };
    this.#renderLicense();
    this.#renderFacts();
  }

  /** 凍結した作品か (ADR 0026)。凍結した作品はもう Gist に書けない。 */
  setFrozen(frozen: boolean): void {
    this.#frozen = frozen;
    this.#renderFacts();
  }

  /** 作品の名前 (帯の入力欄の値)。 */
  setTitle(title: string): void {
    this.#title.textContent = title;
  }

  /** 開いた作品の応答から来る行 (作者・更新・派生元)。作品が替わるたびに渡される。 */
  setSource(source: SketchAboutSource): void {
    this.#source = source;
    this.#renderFacts();
  }

  /** 保存が着地した (更新の行を進める)。 */
  touch(updatedAt: number): void {
    this.#source = { ...this.#source, updatedAt };
    this.#renderFacts();
  }

  /** 今の公開範囲。保存前の作品は null (設定の既定を見せる)。 */
  setVisibility(visibility: Visibility | null): void {
    this.#visibility = visibility;
    this.#renderFacts();
  }

  /**
   * 一覧に載せない理由 (#551 / ADR 0084)。作品を開いたとき・保存が着地したたびに渡される。
   * 公開の作品にだけ、公開範囲の行で「このままでは一覧に載りません」と言う。
   */
  setListingHold(hold: ListingHold | null): void {
    this.#listingHold = hold;
    this.#renderFacts();
  }

  /**
   * 運営の処分 (#451 / ADR 0085)。作品を開いたときに渡される。公開範囲によらず、公開範囲の
   * 行で「運営の確認のため、一覧から外しています」と言う (一覧に載せない理由より先に)。
   */
  setModerationHold(hold: ModerationHold | null): void {
    this.#moderationHold = hold;
    this.#renderFacts();
  }

  /** 作品の置き場 (作品ページと Gist)。保存の状態が変わるたびに渡される。 */
  setLinks(links: {
    readonly sketchId: string | null;
    readonly gistUrl: string | null;
  }): void {
    if (this.#pageLink !== null) {
      this.#pageLink.hidden = links.sketchId === null;
      if (links.sketchId !== null) {
        this.#pageLink.href = sketchPermalink(links.sketchId);
      }
    }
    if (this.#gistLink !== null) {
      this.#gistLink.hidden = links.gistUrl === null;
      if (links.gistUrl !== null) this.#gistLink.href = links.gistUrl;
    }
  }

  /**
   * 開く。作品メニューの項目のほか、未指定のライセンスを選ぶ促し (トーストの操作) からも
   * 開く (#289)。`focus` に `license` を渡すと、ライセンスの欄にフォーカスを置く。
   */
  open(focus: "description" | "license" = "description"): void {
    this.#announceOpen();
    this.#description.value = this.#info.description;
    this.#tags.value = formatTagInput(this.#info.tags);
    this.#aiInvolvement.value = this.#info.aiInvolvement ?? UNSPECIFIED_VALUE;
    this.#note.textContent = this.#saved ? RULES_NOTE : UNSAVED_NOTE;
    // 注意書きは畳んでおく。ただし保存が先に要ること (未保存) は隠さない。
    this.#notes.open = !this.#saved;
    this.#renderLicense();
    this.#renderFacts();
    this.#setError(null);
    this.#setBusy(false);
    if (!this.isOpen) this.#drawer.showPopover();
    // フォーカスは必ず中へ移す。外に残すと Esc が届かず (manual の popover は自分では
    // 閉じない)、キーボードでは閉じられなくなる。未保存の作品は欄が止まっているので、
    // 閉じるボタンへ置く。
    if (!this.#saved) {
      this.#drawer.querySelector<HTMLElement>(".sketch-drawer-close")?.focus();
    } else if (focus === "license" && !this.#license.disabled) {
      this.#license.focus();
    } else {
      this.#description.focus();
    }
  }

  /** 閉じる。送っている間は閉じない (送った値と画面の値が食い違ったまま閉じるため)。 */
  close(): void {
    if (this.#busy || !this.isOpen) return;
    // 中にフォーカスが残ったまま隠すと、行き場を失って body へ落ちる。開いた項目へ返す
    // (項目は作品メニューの中なので、閉じていればメニューの開閉ボタンへ — 設定と同じ)。
    // 保存を押した後は、押したボタンが送信中に無効になってフォーカスが body へ落ちている。
    // そのときも行き場が無いので同じく返す。
    const active = document.activeElement;
    const focusInside =
      active === null ||
      active === document.body ||
      this.#drawer.contains(active);
    this.#drawer.hidePopover();
    if (focusInside) focusMenuOpener(this.#button);
  }

  #find<T extends HTMLElement = HTMLElement>(selector: string): T {
    const element = this.#drawer.querySelector<T>(selector);
    if (element === null) {
      throw new Error(`作品についてのドロワーに ${selector} がありません`);
    }
    return element;
  }

  #buildControls(): void {
    const close = this.#drawer.querySelector(".sketch-drawer-close");
    close?.addEventListener("click", () => this.close());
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

    // ライセンス (#289 / ADR 0044)。選択肢と選べるかどうかは開くたびに決まる (`#renderLicense`)。
    this.#license.id = "license-select";
    this.#license.className = "field field-dense";
    this.#license.addEventListener("change", () => {
      this.#licenseHint.textContent = this.#hintFor(this.#license.value);
    });
    this.#licenseHint.className = "app-field-hint";
    this.#licenseHint.id = "license-hint";
    this.#licenseAssets.className = "app-field-hint";
    this.#licenseAssets.id = "license-assets-note";
    this.#licenseAssets.hidden = true;

    // AI の関与 (#458 / ADR 0071)。「未申告」はいつでも選び直せる値として先頭に置く。
    this.#aiInvolvement.id = "ai-involvement-select";
    this.#aiInvolvement.className = "field field-dense";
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

    this.#visibilityButton.type = "button";
    this.#visibilityButton.className = "button button-dense";
    this.#visibilityButton.id = "sketch-visibility-change";
    this.#visibilityButton.addEventListener("click", () =>
      this.#options.onChangeVisibility()
    );

    const scope = this.#drawer.querySelector("#license-scope-note");
    if (scope !== null) {
      scope.textContent = `${LICENSE_SCOPE_NOTE}選んだライセンスは Gist の LICENSE ファイルにも書かれます (同じ名前のファイルは置き換わります)。`;
    }
    const aiNote = this.#drawer.querySelector("#ai-involvement-note");
    if (aiNote !== null) aiNote.textContent = AI_INVOLVEMENT_NOTE;

    if (this.#danger !== null) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button button-danger button-dense";
      remove.id = "sketch-delete-button";
      remove.textContent = "この作品を削除";
      remove.addEventListener("click", () => this.#options.onDelete());
      this.#danger.appendChild(remove);
    }
    this.#renderOwn();
    this.#renderFacts();
  }

  /** 作者の節と削除は、器ができてから出す (未保存の内容は「新しいスケッチ」で捨てる)。 */
  #renderOwn(): void {
    if (this.#own !== null) this.#own.hidden = !this.#saved;
    if (this.#danger !== null) this.#danger.hidden = !this.#saved;
  }

  /**
   * 行を組み直す。並び・見出し・表記は作品ページと同じ `sketchFacts` から引く。
   *
   * 書く欄 (select) の要素は作り直さずに付け替える — 選びかけの値を消さない。
   */
  #renderFacts(): void {
    const about: SketchAbout = {
      ownerLogin: this.#source.ownerLogin ?? "",
      updatedAt: this.#source.updatedAt ?? 0,
      visibility: this.#visibility ?? this.#options.getDefaultVisibility(),
      license:
        this.#licenseState?.license ??
        (this.#saved ? null : this.#options.getDefaultLicense()),
      aiInvolvement: this.#info.aiInvolvement,
      parent: this.#source.parent,
    };
    this.#renderByline(about);
    const rows: Node[] = [];
    for (const fact of sketchFacts(about)) {
      const dt = document.createElement("dt");
      dt.textContent = fact.label;
      const dd = document.createElement("dd");
      dd.dataset.fact = fact.key;
      for (const node of this.#valueOf(fact)) dd.appendChild(node);
      rows.push(dt, dd);
    }
    this.#facts.replaceChildren(...rows);
  }

  /**
   * 題の下の「作者 · 更新」。作品ページと同じ `sketchByline` から引く。保存した作品の応答が
   * 来るまで (保存前の作品) は作者も更新も無いので、両方そろうまで隠す。
   */
  #renderByline(about: SketchAbout): void {
    const { ownerLogin, updatedAt } = this.#source;
    this.#byline.hidden = ownerLogin === null || updatedAt === null;
    if (this.#byline.hidden) {
      this.#byline.replaceChildren();
      return;
    }
    const { owner, updated } = sketchByline(about);
    const separator = document.createElement("span");
    separator.ariaHidden = "true";
    separator.textContent = "·";
    const when = document.createElement("span");
    when.className = "sketch-updated";
    for (const node of this.#valueOf(updated)) when.appendChild(node);
    when.appendChild(document.createTextNode(` ${updated.label}`));
    this.#byline.replaceChildren(...this.#plainValue(owner), separator, when);
  }

  /** 行の値。直せる行は書く欄、ほかは作品ページと同じ姿。 */
  #valueOf(fact: SketchFact): Node[] {
    switch (fact.key) {
      case "license":
        return [this.#license, this.#licenseHint, this.#licenseAssets];
      case "ai-involvement":
        return [this.#aiInvolvement, this.#aiInvolvementHint];
      case "visibility":
        return this.#visibilityValue(fact);
      case "updated": {
        const time = document.createElement("time");
        if (fact.time !== undefined) {
          time.dateTime = new Date(fact.time).toISOString();
          // 閲覧者のタイムゾーンで描く (エディタは共有キャッシュに載らない)。
          time.textContent = formatDateTime(
            fact.time,
            Intl.DateTimeFormat().resolvedOptions().timeZone
          );
        }
        return [time];
      }
      default:
        return this.#plainValue(fact);
    }
  }

  /** 作品ページと同じ姿の値 (リンクか文字)。 */
  #plainValue(fact: SketchFact): Node[] {
    const element =
      fact.href === undefined
        ? document.createElement("span")
        : document.createElement("a");
    element.textContent = fact.text;
    if (fact.title !== undefined) element.title = fact.title;
    if (element instanceof HTMLAnchorElement && fact.href !== undefined) {
      element.href = fact.href;
      // エディタを離れると書きかけから目が離れるので、作品の外へ出るリンクは別タブで開く。
      element.target = "_blank";
      element.rel = fact.external === true ? "license noopener" : "noopener";
    }
    if (fact.suffix === undefined) return [element];
    // リンクと続きの文字を 1 つにまとめる (値の枠は flex なので、分けると続きが次の行へ落ちる)。
    const group = document.createElement("span");
    group.appendChild(element);
    group.appendChild(document.createTextNode(fact.suffix));
    return [group];
  }

  /** 公開範囲。今の状態と、反対側へ変えるボタン (保存した作品だけ)。 */
  #visibilityValue(fact: SketchFact): Node[] {
    const label = document.createElement("span");
    label.id = "sketch-visibility";
    label.textContent = fact.text;
    if (fact.title !== undefined) label.title = fact.title;
    if (!this.#saved || this.#visibility === null) {
      const hint = document.createElement("span");
      hint.className = "app-field-hint";
      hint.textContent = "保存すると設定の既定の公開範囲になります";
      return [label, hint];
    }
    this.#visibilityButton.textContent = visibilityMenuLabel(this.#visibility);
    const nodes: Node[] = [label, this.#visibilityButton];
    const note =
      this.#moderationHold !== null
        ? moderationHoldNote()
        : this.#visibility === "unlisted"
          ? UNLISTED_NOTE
          : this.#listingHold === null
            ? null
            : listingHoldNote(this.#listingHold);
    if (note !== null) {
      const hint = document.createElement("span");
      hint.className = "app-field-hint";
      hint.id = "sketch-visibility-note";
      hint.textContent = note;
      nodes.push(hint);
    }
    return nodes;
  }

  /**
   * ライセンスの欄を今の状態で組み直す。
   *
   * 選べないとき (保存前・凍結・縛りで固定・範囲が読めない) は無効にして、**理由を欄の
   * すぐ下に書く**。無効の select だけでは、なぜ変えられないのか分からない。
   */
  #renderLicense(): void {
    this.#renderLicenseAssets();
    const select = this.#license;
    select.replaceChildren();
    const state = this.#licenseState;

    if (!this.#saved || state === null) {
      // 保存前は、保存したときに入る値 (設定の既定) を見せる。
      const fallback = this.#options.getDefaultLicense();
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
      // 未指定は「選び直せる値」ではない (未指定へは戻せない — ADR 0044 決定 5)。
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
    appendLicenseOptions(select, state.options);
    select.value = state.license ?? UNSPECIFIED_VALUE;

    const lock = this.#frozen ? FROZEN_LICENSE_HINT : licenseLockReason(state);
    this.#licenseLocked = lock !== null;
    select.disabled = this.#licenseLocked;
    this.#licenseHint.textContent = lock ?? this.#hintFor(select.value);
  }

  /**
   * アセットを使っている作品にだけ、数と「他の人の素材は説明に出典とライセンスを」を
   * 添える (#395)。選べるかどうか (保存前・固定) に関わらず出す — 出典を書くのは説明の欄で、
   * ライセンスを変えられなくても書ける。
   */
  #renderLicenseAssets(): void {
    const note = licenseAssetNote(this.#options.getAssetCount());
    this.#licenseAssets.hidden = note === null;
    this.#licenseAssets.textContent = note ?? "";
  }

  /** 選んでいる値の説明。未指定なら選ぶよう促す (作者自身の LICENSE があれば促さない)。 */
  #hintFor(value: string): string {
    if (isLicense(value)) return licenseHint(value);
    return this.#licenseState?.authorLicenseFile === true
      ? AUTHOR_LICENSE_FILE_NOTE
      : "ライセンスがまだありません。p5stage の外で再利用してよい条件を選んでください";
  }

  #option(license: License): HTMLOptionElement {
    return licenseOption(license);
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

  /** 送っている間は入力も閉じる操作も止める。 */
  #setBusy(busy: boolean): void {
    this.#busy = busy;
    this.#proceed.disabled = busy || !this.#saved;
    this.#proceed.textContent = busy ? "保存中…" : "保存";
    this.#description.disabled = busy || !this.#saved;
    this.#tags.disabled = busy || !this.#saved;
    this.#license.disabled = busy || this.#licenseLocked;
    this.#aiInvolvement.disabled = busy || this.#aiInvolvementLocked();
    this.#aiInvolvementHint.textContent = this.#aiInvolvementHintFor(
      this.#aiInvolvement.value
    );
  }

  /**
   * 書き替えを送る。形の検査はここでも通す (`normalizeDescription` / `parseTagInput`)。
   * 規則そのものは 1 か所 (`lib/sketches/`) にあるので、サーバと 2 度見ても食い違わない。
   */
  async #run(): Promise<void> {
    if (this.#busy || !this.#saved) return;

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
        this.#options
      );
    } finally {
      this.#setBusy(false);
    }
    // 説明とタグが断られても、通ったライセンスは今の値として持ち直す (二重に送らない)。
    if (result.licenseState !== null) this.setLicense(result.licenseState);
    if (!result.ok) {
      // 失敗したら閉じない。打ち直しがその場でできる。
      this.#setError(result.message);
      return;
    }
    this.setInfo(info);
    this.close();
  }
}
