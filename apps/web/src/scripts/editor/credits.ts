import type { SketchAboutParent } from "../../lib/sketches/sketch-about";

/**
 * 作者と原作者の表示名。この画面用の任意入力で、このページの外に送らず、スタジオ限定の名前も
 * 引かない。空の間は、欄の薄い文字が ID を示す。
 */
export class Credits {
  readonly #author =
    document.querySelector<HTMLInputElement>("#credit-author")!;
  readonly #original =
    document.querySelector<HTMLInputElement>("#credit-original")!;
  #login: string | null = null;
  #parent: string | null = null;

  setSource(login: string | null, parent: SketchAboutParent | null): void {
    const original = parent?.kind === "public" ? parent.ownerLogin : null;
    if (login !== this.#login) this.#author.value = "";
    if (original !== this.#parent) this.#original.value = "";
    this.#login = login;
    this.#parent = original;
    this.#author.placeholder = login === null ? "" : `@${login}`;
    this.#original.placeholder = original === null ? "" : `@${original}`;
    document.querySelector<HTMLElement>("#credit-fields")!.hidden =
      login === null;
    this.#original.closest("label")!.hidden = original === null;
  }
}
