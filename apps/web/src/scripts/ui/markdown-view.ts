/**
 * Markdown から作った HTML を、開いたまま描き直す (#1403)。エディタの下見と、作品ページで
 * 版を行き来するときに使う。HTML は `lib/markdown/render.ts` が作ったものだけを渡す。
 */

import { startCardMotion } from "./card-motion";
import { startCopyCode } from "./copy-code";

export class MarkdownView {
  readonly #host: HTMLElement;
  /** 描いた塊の元の HTML。`#host` の子と同じ順に並ぶ。 */
  #shown: string[];

  /** `host` にサーバが描いた中身があれば、それを引き継ぐ。 */
  constructor(host: HTMLElement) {
    this.#host = host;
    this.#shown = [...host.children].map((block) => block.outerHTML);
    startCopyCode(host);
    startCardMotion(host, "video[data-md-video]");
  }

  /**
   * 変わった塊だけを差し替える。全部を作り直すと、1 文字打つたびに画像がちらつき、
   * 埋め込んだ動画が最初に戻る。
   */
  render(html: string): void {
    const template = document.createElement("template");
    template.innerHTML = html;
    const next = [...template.content.children];
    const sources = next.map((block) => block.outerHTML);
    const shown = this.#shown;

    let head = 0;
    while (head < sources.length && sources[head] === shown[head]) head += 1;
    let tail = 0;
    const rest = Math.min(sources.length, shown.length) - head;
    while (tail < rest && sources.at(-1 - tail) === shown.at(-1 - tail)) {
      tail += 1;
    }

    const old = [...this.#host.children];
    const after = old[old.length - tail] ?? null;
    for (const block of old.slice(head, old.length - tail)) {
      this.#host.removeChild(block);
    }
    for (const block of next.slice(head, next.length - tail)) {
      this.#host.insertBefore(block, after);
    }
    this.#shown = sources;
    startCopyCode(this.#host);
  }
}
