/** スケッチの出力 (ADR 0007)。受信時に集約し、描画直前に差分を反映する。 */
import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import type { ConsoleLevel } from "@p5stage/shared";

import "../../styles/console-panel.css";
import { ConsoleLog, type ConsoleEntry } from "./console-log";

const t = editorMessages(pageLocale());

/** 下端からこの距離までなら「末尾を見ている」とみなし、新しい行へ追従する。 */
const STICK_THRESHOLD_PX = 8;

export class ConsolePanel {
  readonly #log = new ConsoleLog();
  readonly #container: HTMLElement;
  readonly #countEl: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #lines: HTMLOListElement;
  readonly #history = document.createElement("div");
  readonly #archive = document.createElement("div");
  readonly #error = document.createElement("div");
  readonly #latest = document.createElement("div");
  #frame: number | undefined;
  #appended = 0;
  #renderedLast: ConsoleEntry | undefined;

  constructor(container: HTMLElement) {
    this.#container = container;
    this.#container.classList.add("console-panel");

    this.#toggle = document.createElement("button");
    this.#toggle.type = "button";
    this.#toggle.className = "console-panel-toggle";
    const label = document.createElement("span");
    label.textContent = t.console;
    this.#countEl = document.createElement("span");
    this.#countEl.className = "console-panel-count";
    this.#toggle.appendChild(label);
    this.#toggle.appendChild(this.#countEl);
    this.#toggle.addEventListener("click", () => {
      this.#expand(Boolean(this.#history.hidden));
    });

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "console-panel-clear";
    clear.textContent = t.clearConsole;
    clear.title = t.clearConsoleNote;
    clear.addEventListener("click", () => this.clear());

    const head = document.createElement("div");
    head.className = "console-panel-head";
    head.appendChild(this.#toggle);
    head.appendChild(clear);

    this.#lines = document.createElement("ol");
    this.#lines.className = "console-panel-lines";
    this.#lines.setAttribute("aria-label", t.consoleLines);
    this.#archive.className = "console-archived";
    this.#archive.hidden = true;
    this.#history.className = "console-history";
    this.#history.id = "console-history";
    this.#history.tabIndex = 0;
    this.#history.replaceChildren(this.#archive, this.#lines);
    this.#toggle.setAttribute("aria-controls", this.#history.id);

    // 読み上げるのは変化したエラー本文だけ。通常行と繰り返し回数は通知しない。
    this.#error.className = "console-summary-error";
    this.#error.setAttribute("role", "status");
    this.#latest.className = "console-latest";
    this.#container.replaceChildren(
      head,
      this.#error,
      this.#latest,
      this.#history
    );
    this.#container.hidden = true;
    this.#expand(false);
  }

  add(level: ConsoleLevel, message: string, timestamp: number): void {
    const update = this.#log.add(level, message, timestamp);
    // 背景タブで描画が止まっても、未描画の行は ConsoleLog にある分しか持たない。
    if (update.kind === "appended")
      this.#appended = Math.min(this.#appended + 1, this.#log.entries.length);
    this.#frame ??= requestAnimationFrame(() => this.#render());
  }

  clear(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    this.#log.clear();
    this.#appended = 0;
    this.#renderedLast = undefined;
    this.#container.hidden = true;
    this.#lines.replaceChildren();
    for (const el of [this.#error, this.#latest, this.#archive, this.#countEl])
      el.textContent = "";
    this.#archive.hidden = true;
  }

  dispose(): void {
    this.clear();
    this.#container.replaceChildren();
  }

  #expand(open: boolean): void {
    this.#history.hidden = !open;
    this.#toggle.setAttribute("aria-expanded", String(open));
    this.#toggle.title = open ? t.closeConsole : t.openConsole;
    this.#toggle.setAttribute("aria-label", this.#toggle.title);
    if (open) this.#history.scrollTop = this.#history.scrollHeight;
  }

  #render(): void {
    this.#frame = undefined;
    const history = this.#history;
    const stick =
      !history.hidden &&
      history.scrollHeight - history.scrollTop - history.clientHeight <
        STICK_THRESHOLD_PX;

    const entries = this.#log.entries;
    // 前回の末尾だけは繰り返しで差し替わる。先頭の脱落と新しい末尾をまとめて反映する。
    const retained = entries.length - this.#appended;
    while (this.#lines.childElementCount > retained)
      this.#lines.firstElementChild?.remove();
    const previous = entries[retained - 1];
    const last = this.#lines.lastElementChild;
    if (
      previous &&
      previous !== this.#renderedLast &&
      last instanceof HTMLElement
    )
      this.#fillLine(last, previous);
    if (this.#appended > 0) {
      const fragment = document.createDocumentFragment();
      for (const entry of entries.slice(retained)) {
        fragment.appendChild(this.#createLine(entry));
      }
      this.#lines.appendChild(fragment);
    }
    this.#appended = 0;
    this.#renderedLast = entries.at(-1);

    const error = this.#log.latestError;
    const latest = this.#renderedLast;
    if (this.#container.hidden) this.#container.hidden = false;
    const errors = this.#log.countOf("error");
    const total = this.#log.total;
    this.#countEl.textContent =
      errors > 0 ? t.consoleErrors(total, errors) : t.consoleCount(total);
    this.#countEl.classList.toggle("has-error", errors > 0);
    if (error) {
      const message = error.message || t.consoleError;
      if (this.#error.textContent !== message)
        this.#error.textContent = message;
      const archived = !entries.includes(error);
      const detail = archived ? t.consoleLastError(message) : "";
      if (this.#archive.textContent !== detail) {
        this.#archive.hidden = !archived;
        this.#archive.textContent = detail;
      }
    }
    const line = latest && latest !== error ? latest.message : "";
    if (this.#latest.textContent !== line) this.#latest.textContent = line;
    if (stick) history.scrollTop = history.scrollHeight;
  }

  #createLine(entry: ConsoleEntry): HTMLElement {
    const line = document.createElement("li");
    const count = document.createElement("span");
    count.className = "console-line-count";
    const message = document.createElement("span");
    message.className = "console-line-message";
    line.appendChild(count);
    line.appendChild(message);
    this.#fillLine(line, entry);
    return line;
  }

  #fillLine(line: HTMLElement, entry: ConsoleEntry): void {
    line.className = `console-line console-${entry.level}`;
    const count = line.querySelector(".console-line-count");
    const message = line.querySelector(".console-line-message");
    if (count !== null) {
      count.textContent = entry.count > 1 ? `${entry.count}` : "";
    }
    if (message !== null) message.textContent = entry.message;
  }
}
