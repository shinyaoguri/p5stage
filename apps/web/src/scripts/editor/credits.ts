import type { SketchAboutParent } from "../../lib/sketches/sketch-about";

/** 表示名はこの画面用の任意入力。このページの外に送らず、スタジオ限定の名前も引かない。 */
export class Credits {
  readonly #author =
    document.querySelector<HTMLInputElement>("#credit-author")!;
  readonly #original =
    document.querySelector<HTMLInputElement>("#credit-original")!;
  #login: string | null = null;
  #parent: string | null = null;

  constructor() {
    this.#author.addEventListener("input", () => this.#paint());
    this.#original.addEventListener("input", () => this.#paint());
  }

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
    this.#paint();
  }

  #paint(): void {
    const author = document.querySelector<HTMLElement>("#project-author")!;
    author.textContent = this.#login ? "@" + this.#login : "";
    author.title = author.textContent;
    for (const target of document.querySelectorAll<HTMLElement>(
      ".editor-credits"
    )) {
      target.replaceChildren();
      if (!this.#login) continue;
      const line = (prefix: string, name: string, login: string) => {
        const row = document.createElement("span");
        const id = document.createElement("span");
        id.textContent = `@${login}`;
        row.replaceChildren(prefix, name.trim() ? name.trim() + " " : "", id);
        row.title = row.textContent;
        target.appendChild(row);
      };
      line("", this.#author.value, this.#login);
      if (this.#parent)
        line("Original by ", this.#original.value, this.#parent);
    }
  }
}
