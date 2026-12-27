/**
 * スケッチの出力 (ADR 0007)。受信時に集約し、描画直前に差分を反映する。
 *
 * 枠も地も無い文字だけを作品に重ねる (#1293)。新しい行が下に来て、前の行は中をスクロールして
 * 読む。最後のエラーだけは行の並びから抜いて下端に固定するので、通常のログが流れ続けても見える。
 * 件数と消去は、ログに触れているかフォーカスがある間だけ CSS が見せる。
 */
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
  readonly #countEl = document.createElement("span");
  readonly #history = document.createElement("div");
  readonly #lines = document.createElement("ol");
  readonly #pinned = document.createElement("div");
  readonly #pinnedCount = document.createElement("span");
  readonly #error = document.createElement("div");
  #frame: number | undefined;
  #appended = 0;
  #renderedLast: ConsoleEntry | undefined;
  /** 下端に固定したので、並びでは隠している行。 */
  #lifted: HTMLElement | undefined;

  constructor(container: HTMLElement) {
    this.#container = container;
    this.#container.classList.add("console-panel");

    this.#countEl.className = "console-panel-count";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "console-panel-clear";
    clear.textContent = t.clearConsole;
    clear.title = t.clearConsoleNote;
    clear.addEventListener("click", () => this.clear());
    const head = document.createElement("div");
    head.className = "console-panel-head";
    head.replaceChildren(this.#countEl, clear);

    this.#lines.className = "console-panel-lines";
    this.#lines.setAttribute("aria-label", t.consoleLines);
    this.#history.className = "console-history";
    // キーボードでスクロールでき、触れただけでも件数と消去が出るように、フォーカスを受ける。
    this.#history.tabIndex = 0;
    this.#history.setAttribute("role", "group");
    this.#history.setAttribute("aria-label", t.console);
    this.#history.replaceChildren(this.#lines);

    // 読み上げるのは変化したエラー本文だけ。通常行と繰り返し回数は通知しない。
    this.#pinnedCount.className = "console-line-count";
    this.#error.className = "console-summary-error";
    this.#error.setAttribute("role", "status");
    this.#pinned.className = "console-pinned";
    this.#pinned.tabIndex = -1;
    this.#pinned.replaceChildren(this.#pinnedCount, this.#error);

    this.#container.replaceChildren(head, this.#history, this.#pinned);
    this.#container.hidden = true;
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
    this.#lifted = undefined;
    this.#container.hidden = true;
    this.#lines.replaceChildren();
    for (const el of [this.#error, this.#pinnedCount, this.#countEl])
      el.textContent = "";
  }

  dispose(): void {
    this.clear();
    this.#container.replaceChildren();
  }

  #render(): void {
    this.#frame = undefined;
    const history = this.#history;
    const stick =
      this.#container.hidden ||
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

    if (this.#container.hidden) this.#container.hidden = false;
    const errors = this.#log.countOf("error");
    const total = this.#log.total;
    this.#countEl.textContent =
      errors > 0 ? t.consoleErrors(total, errors) : t.consoleCount(total);
    this.#pin(this.#log.latestError);
    if (stick) history.scrollTop = history.scrollHeight;
  }

  /** 最後のエラーを下端に固定し、並びの同じ行は隠す (同じ文を 2 か所に出さない)。 */
  #pin(error: ConsoleEntry | undefined): void {
    if (error === undefined) return;
    const message = error.message || t.consoleError;
    if (this.#error.textContent !== message) this.#error.textContent = message;
    this.#pinnedCount.textContent = repeatText(error);

    const index = this.#log.entries.indexOf(error);
    const line = index < 0 ? undefined : this.#lines.children[index];
    const lifted = line instanceof HTMLElement ? line : undefined;
    if (lifted === this.#lifted) return;
    if (this.#lifted !== undefined) this.#lifted.hidden = false;
    if (lifted !== undefined) lifted.hidden = true;
    this.#lifted = lifted;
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
    if (count !== null) count.textContent = repeatText(entry);
    if (message !== null) message.textContent = entry.message;
  }
}

/** まとめた回数。1 回だけの行では空。 */
function repeatText(entry: ConsoleEntry): string {
  return entry.count > 1 ? `${entry.count}` : "";
}
