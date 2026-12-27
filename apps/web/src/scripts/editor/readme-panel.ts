/**
 * 右のパネルの「解説」のタブ (#1403)。`README.md` を読む側の見た目で出し、書くたびに追う。
 *
 * 書くのはほかのファイルと同じエディタのタブで、ここには編集欄を置かない。描画の道具
 * (markdown-it) は、このタブを初めて見せたときに読み込む。
 */

import { README_FILE, readmeName, readmeText } from "../../lib/sketches/readme";
import type { SketchFiles } from "@p5stage/shared";
import { MarkdownView } from "../ui/markdown-view";

export interface ReadmePanelOptions {
  getFiles(): SketchFiles;
  getActiveFile(): string;
  /** 解説のファイルを開く。`create` なら、題だけの下書きを足してから開く。 */
  onEdit(name: string, create: boolean): void;
}

function find(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`解説の ${selector} がありません`);
  return element;
}

export class ReadmePanel {
  readonly #options: ReadmePanelOptions;
  readonly #body = find("#readme-body");
  readonly #empty = find("#readme-empty");
  readonly #edit = find("#readme-edit");
  readonly #view = new MarkdownView(this.#body);
  /** 見せている間だけ入る。 */
  #render: ((text: string) => string) | null = null;

  constructor(options: ReadmePanelOptions) {
    this.#options = options;
    find("#readme-start").addEventListener("click", () => this.#openFile());
    this.#edit.addEventListener("click", () => this.#openFile());
  }

  /** タブを見せたときの読み込み (EditorTools の `load`)。 */
  async load(): Promise<(signal: AbortSignal) => void> {
    const { renderMarkdown } = await import("../../lib/markdown/render");
    return (signal) => {
      this.#render = (text) => renderMarkdown(text, { headingBase: 2 });
      signal.addEventListener("abort", () => (this.#render = null), {
        once: true,
      });
      this.sync();
    };
  }

  /** 書いた中身・ファイルの構成・開いているファイルが変わったとき。見せていなければ何もしない。 */
  sync(): void {
    if (this.#render === null) return;
    const files = this.#options.getFiles();
    const names = Object.keys(files);
    const text = readmeText(files);
    this.#empty.hidden = text !== null;
    this.#body.hidden = text === null;
    this.#edit.hidden =
      text === null || this.#options.getActiveFile() === readmeName(names);
    this.#view.render(text === null ? "" : this.#render(text));
  }

  #openFile(): void {
    const name = readmeName(Object.keys(this.#options.getFiles()));
    this.#options.onEdit(name ?? README_FILE, name === null);
  }
}
