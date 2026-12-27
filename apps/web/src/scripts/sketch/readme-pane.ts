/**
 * 作品ページの「解説」(#1403)。帯のボタンで、作品の横に解説の欄を開く。
 *
 * 最初の中身はサーバが描いてある。版を行き来したときと、作者の保存に追従したときだけ、その版の
 * 解説をここで描き直す (描画の道具はそのとき初めて読み込む)。開いたかどうかは覚えない。
 * `#readme` を付けた URL は、開いた形で始める。
 */

import type { SketchFiles } from "@p5stage/shared";

import { readmeText } from "../../lib/sketches/readme";
import { sketchMessages } from "../../lib/i18n/sketch";
import { MarkdownView } from "../ui/markdown-view";
import { pageLocale } from "../ui/page-locale";
import { viewMenuItem } from "../ui/view-toggle";

const OPEN_HASH = "#readme";

export class ReadmePane {
  readonly #root: HTMLElement;
  readonly #toggle: HTMLElement;
  readonly #pane: HTMLElement;
  readonly #origin: HTMLElement | null;
  /** とても狭い幅で、帯のボタンの代わりをする「表示」の項目 (styles/sketch-readme.css)。 */
  #menuItem: HTMLElement | null = null;
  readonly #view: MarkdownView;
  /** 今出している解説。無い版では null。 */
  #text: string | null;
  /** 開いた時点の解説。「元の作品の解説」の札は、これを出している間だけ正しい。 */
  readonly #initial: string | null;
  /** 閲覧者が開いているか。解説の無い版を挟んでも覚えておく。 */
  #open = false;

  constructor(root: HTMLElement, files: SketchFiles) {
    const find = (selector: string): HTMLElement => {
      const element = root.querySelector<HTMLElement>(selector);
      if (element === null) throw new Error(`解説の ${selector} がありません`);
      return element;
    };
    this.#root = root;
    this.#toggle = find("#sketch-readme-toggle");
    this.#pane = find("#sketch-readme");
    this.#origin = root.querySelector("#sketch-readme-origin");
    this.#view = new MarkdownView(find("#sketch-readme-body"));
    this.#text = this.#initial = readmeText(files);
    this.#open = window.location.hash === OPEN_HASH;
    this.#toggle.addEventListener("click", () => this.#flip());
    this.#sync();
  }

  /** 表示モードの切り替えを組み立てた後に呼ぶ。「表示」のメニューに項目を足す。 */
  joinViewMenu(): void {
    const menu = this.#root.querySelector("#view-menu .menu-body");
    if (menu === null || this.#menuItem !== null) return;
    const label = sketchMessages(pageLocale()).readme;
    this.#menuItem = viewMenuItem("view-menu-readme", "readme", label);
    this.#menuItem.addEventListener("click", () => this.#flip());
    menu.insertBefore(this.#menuItem, menu.querySelector("#view-menu-code"));
    this.#sync();
  }

  #flip(): void {
    this.#open = !this.#open;
    this.#sync();
  }

  /** 別の版の中身が出た。 */
  update(files: SketchFiles): void {
    const text = readmeText(files);
    if (text === this.#text) return;
    this.#text = text;
    if (text !== null) void this.#paint(text);
    this.#sync();
  }

  async #paint(text: string): Promise<void> {
    const { renderMarkdown } = await import("../../lib/markdown/render");
    // 読み込む間に、また別の版へ移っていることがある。
    if (text === this.#text) {
      this.#view.render(renderMarkdown(text, { headingBase: 2 }));
    }
  }

  #sync(): void {
    const has = this.#text !== null;
    const open = has && this.#open;
    this.#toggle.hidden = !has;
    this.#toggle.setAttribute("aria-expanded", String(open));
    this.#toggle.classList.toggle("is-active", open);
    if (this.#menuItem !== null) {
      this.#menuItem.hidden = !has;
      this.#menuItem.setAttribute("aria-pressed", String(open));
    }
    this.#pane.hidden = !open;
    if (open) this.#root.dataset.readme = "open";
    else delete this.#root.dataset.readme;
    if (this.#origin !== null) {
      this.#origin.hidden = this.#text !== this.#initial;
    }
  }
}
