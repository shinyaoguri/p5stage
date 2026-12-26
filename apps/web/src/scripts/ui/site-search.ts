/**
 * ヘッダーの検索をその場で開く (#396)。
 *
 * ヘッダーの検索は `/search` へのリンクで、**スクリプトが動かなければそのまま
 * ページ遷移する** (SearchForm.astro の方針どおり JS 無しでも検索できる)。
 * ここはその上に載せるプログレッシブエンハンスメントで、リンクを押す・`/` を打つ・
 * `Ctrl/⌘+K` を押すと、ページを離れずにオーバーレイ (`<dialog>`) の入力欄を開く。
 *
 * 入力欄と候補は combobox + listbox の組み (ARIA 1.2)。フォーカスは入力欄に置いた
 * まま、`↑↓` で選んだ候補を `aria-activedescendant` で指す。候補を選ばずに Enter を
 * 押すと、オーバーレイの中の素の `<form>` がそのまま `/search?q=…` へ送る。
 * 最近の検索は、送った入口を問わず結果ページを開いた時点で覚える
 * (`rememberCurrentSearch`)。
 *
 * **ショートカットキーは入力中には奪わない。** `/` は入力欄・textarea・contenteditable
 * (Monaco もここに入る) にフォーカスがあるときは素通しする。サイト共通ヘッダーは
 * エディタに載らないので Monaco の `Ctrl+K` とはぶつからないが、念のため同じ判定を
 * `Ctrl/⌘+K` にも掛ける。
 */

import { splitLocale } from "../../lib/i18n/locale";
import { siteMessages } from "../../lib/i18n/site";
import {
  readRecentSearches,
  rememberSearch,
  suggestSearch,
  type SearchHint,
  type SearchSuggestion,
} from "../../lib/sketches/search-suggestions";
import { pageLocale, pagePath } from "./page-locale";

const t = siteMessages(pageLocale());

/** 最近の検索の置き場 (localStorage のキー)。この端末の中だけに残る。 */
const RECENT_KEY = "p5stage:recent-searches";

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function loadRecent(): string[] {
  try {
    const raw = storage()?.getItem(RECENT_KEY);
    return raw ? readRecentSearches(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function saveRecent(query: string): void {
  try {
    storage()?.setItem(
      RECENT_KEY,
      JSON.stringify(rememberSearch(loadRecent(), query))
    );
  } catch {
    // 覚えられなくても検索はできる。候補が 1 つ減るだけ。
  }
}

/** ショートカットキーを奪ってはいけない場所 (打っている最中) か。 */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    // チェックボックスやボタンの上で `/` を打っても文字は入らないので奪ってよい。
    return ![
      "checkbox",
      "radio",
      "button",
      "submit",
      "reset",
      "range",
    ].includes(target.type);
  }
  return false;
}

/** 候補 1 行の見出し。 */
function labelOf(option: SearchSuggestion): string {
  switch (option.kind) {
    case "search":
      return t.searchFor(option.query);
    case "recent":
      return option.query;
    case "tag":
      return t.browseTag(option.tag);
  }
}

/** 候補 1 行の右に添える種類のラベル。 */
function kindOf(option: SearchSuggestion): string {
  switch (option.kind) {
    case "search":
      return t.search;
    case "recent":
      return t.recentSearch;
    case "tag":
      return t.tag;
  }
}

/** 引けない語の知らせの文。 */
function hintOf(hint: SearchHint): string {
  return hint.kind === "too-short"
    ? t.termTooShort
    : t.termsIgnored(hint.words);
}

export class SiteSearch {
  readonly #trigger: HTMLAnchorElement;
  readonly #dialog: HTMLDialogElement;
  readonly #input: HTMLInputElement;
  readonly #list: HTMLUListElement;
  readonly #hint: HTMLElement;
  #options: readonly SearchSuggestion[] = [];
  #active = -1;

  constructor(trigger: HTMLAnchorElement, dialog: HTMLDialogElement) {
    this.#trigger = trigger;
    this.#dialog = dialog;
    this.#input = dialog.querySelector("input")!;
    this.#list = dialog.querySelector("ul")!;
    this.#hint = dialog.querySelector(".site-search-hint")!;

    // JS が動いたので、リンクは「その場で開くボタン」として振る舞う。
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", dialog.id);
    trigger.addEventListener("click", (event) => {
      // 新しいタブで開く操作 (中クリック・修飾キー付き) はリンクのままにする。
      if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
      if (event.shiftKey || event.altKey) return;
      event.preventDefault();
      this.open();
    });

    document.addEventListener("keydown", (event) => this.#onGlobalKey(event));

    this.#input.addEventListener("input", () => this.#render());
    this.#input.addEventListener("keydown", (event) => this.#onInputKey(event));
    this.#list.addEventListener("click", (event) => {
      const item = (event.target as Element).closest<HTMLElement>("[data-i]");
      if (item) this.#choose(Number(item.dataset.i));
    });
    // 候補の上でマウスを押してもフォーカスを入力欄から動かさない。
    this.#list.addEventListener("mousedown", (event) => event.preventDefault());

    // 外側 (背景) を押したら閉じる。`<dialog>` の外側のクリックは dialog 自身に届く。
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) this.close();
    });
    dialog.addEventListener("close", () => this.#afterClose());
  }

  /** オーバーレイを開いて入力欄へフォーカスを移す。 */
  open(): void {
    if (this.#dialog.open) {
      this.#input.focus();
      return;
    }
    this.#trigger.setAttribute("aria-expanded", "true");
    this.#dialog.showModal();
    this.#input.focus();
    this.#input.select();
    this.#render();
  }

  close(): void {
    if (this.#dialog.open) this.#dialog.close();
  }

  #afterClose(): void {
    this.#trigger.setAttribute("aria-expanded", "false");
    // `/` で開いたときは開く前のフォーカスが body なので、ブラウザ任せにせず
    // 開くボタンへ戻す (次に Enter / Space で開き直せる)。
    this.#trigger.focus();
  }

  #onGlobalKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    if (this.#dialog.open) return;
    const slash =
      event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey;
    const commandK =
      event.key.toLowerCase() === "k" &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey;
    if (!slash && !commandK) return;
    if (isTyping(event.target)) return;
    // 他のダイアログが開いているときは、その上に重ねない。
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    this.open();
  }

  #onInputKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const count = this.#options.length;
    switch (event.key) {
      case "ArrowDown":
        if (count === 0) return;
        event.preventDefault();
        this.#setActive((this.#active + 1) % count);
        break;
      case "ArrowUp":
        if (count === 0) return;
        event.preventDefault();
        this.#setActive(this.#active <= 0 ? count - 1 : this.#active - 1);
        break;
      case "Enter":
        // 候補を選んでいなければ、フォームがそのまま `/search?q=…` へ送る。
        if (this.#active < 0) return;
        event.preventDefault();
        this.#choose(this.#active);
        break;
    }
  }

  #choose(index: number): void {
    const option = this.#options[index];
    if (!option) return;
    window.location.assign(pagePath(option.href));
  }

  #setActive(index: number): void {
    this.#active = index;
    const items = this.#list.querySelectorAll<HTMLElement>("[role='option']");
    items.forEach((item, i) => {
      item.setAttribute("aria-selected", String(i === index));
    });
    const current = items[index];
    if (current) {
      this.#input.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else {
      this.#input.removeAttribute("aria-activedescendant");
    }
  }

  #render(): void {
    const { options, hint } = suggestSearch(this.#input.value, loadRecent());
    this.#options = options;
    this.#active = -1;
    this.#input.removeAttribute("aria-activedescendant");

    this.#list.replaceChildren(
      ...options.map((option, i) => {
        const item = document.createElement("li");
        item.id = `${this.#list.id}-${i}`;
        item.className = "site-search-option";
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");
        item.dataset.i = String(i);
        item.dataset.kind = option.kind;

        const label = document.createElement("span");
        label.className = "site-search-option-label";
        label.textContent = labelOf(option);
        const kind = document.createElement("span");
        kind.className = "site-search-option-kind";
        kind.textContent = kindOf(option);
        item.replaceChildren(label, kind);
        return item;
      })
    );

    const expanded = options.length > 0;
    this.#input.setAttribute("aria-expanded", String(expanded));
    this.#list.hidden = !expanded;
    this.#hint.textContent = hint === null ? "" : hintOf(hint);
    this.#hint.hidden = hint === null;
  }
}

/**
 * 検索結果のページで引いた語も最近の検索に入れる。結果ページの本文の入力欄から
 * 送った語もここを通るので、送った入口を問わず残る。
 */
export function rememberCurrentSearch(url: URL): void {
  if (splitLocale(url.pathname)?.pathname !== "/search") return;
  const q = url.searchParams.get("q");
  if (q) saveRecent(q);
}
