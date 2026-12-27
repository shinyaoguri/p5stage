import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import { drawFrame } from "../ui/frame";

const t = editorMessages(pageLocale());

type Activate = (signal: AbortSignal) => void;
type Load = (signal: AbortSignal) => Promise<Activate>;

/** 読込と、表示中だけ必要な購読を同じ寿命にする。DOM を触るのは読込後の Activate から。 */
export class ToolSession {
  #current?: AbortController;

  async start(load: Load, failed: () => void): Promise<void> {
    this.stop();
    this.#current = new AbortController();
    const { signal } = this.#current;
    try {
      const activate = await load(signal);
      if (!signal.aborted) activate(signal);
    } catch {
      if (signal.aborted) return;
      this.stop();
      failed();
    }
  }

  stop(): void {
    this.#current?.abort();
    this.#current = undefined;
  }
}

/** パネルの中のタブ 1 つ。 */
export interface ToolTab<Key extends string> {
  readonly key: Key;
  readonly tab: HTMLElement;
  readonly body: HTMLElement;
  /** 書きながら読むタブ。打鍵中も本文を薄めない。 */
  readonly reading?: boolean;
  readonly load?: Load;
}

interface ToolPanel<Key extends string> {
  readonly panel: HTMLElement;
  readonly opener: HTMLElement;
  readonly close: HTMLElement;
  /** 並び順。最初に見せるのは `selected` を渡さなければ先頭。 */
  readonly tabs: readonly ToolTab<Key>[];
  readonly selected?: Key;
}

/**
 * 1 枚のパネルの開閉と、その中のタブ (ADR 0123 の 2026-12-27 の改訂)。
 *
 * 隠したタブの中身は文書に残すので、入力途中の値とスクロールの位置はそのまま続く。どのタブを
 * 見ていたかは、パネルを閉じても覚えている (読み直すと先頭に戻る)。
 */
export class EditorTools<Key extends string> {
  readonly #session = new ToolSession();
  readonly #options: ToolPanel<Key>;
  #current: ToolTab<Key>;

  constructor(options: ToolPanel<Key>) {
    this.#options = options;
    const { panel, opener, close, tabs } = options;
    this.#current =
      tabs.find((tab) => tab.key === options.selected) ?? tabs[0]!;
    drawFrame(panel, "inspector");
    opener.addEventListener("click", () => {
      this.show();
      close.focus({ preventScroll: true });
    });
    close.addEventListener("click", () => this.hide());
    panel.addEventListener("keydown", (event) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        // WebKit では変換確定直前の keydown で isComposing が既に false の場合がある。
        event.keyCode === 229 ||
        document.querySelector(":popover-open,dialog[open]")
      )
        return;
      event.stopPropagation();
      this.hide();
    });
    tabs.forEach((entry, index) => {
      entry.tab.addEventListener("click", () => this.select(entry.key));
      entry.tab.addEventListener("keydown", (event) => {
        const next = {
          ArrowRight: index + 1,
          ArrowLeft: index - 1 + tabs.length,
          Home: 0,
          End: tabs.length - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const target = tabs[next % tabs.length]!;
        this.select(target.key);
        target.tab.focus();
      });
    });
    this.#paint();
    opener.hidden = !panel.hidden;
    if (!panel.hidden) this.#start();
  }

  select(key: Key): void {
    const next = this.#options.tabs.find((tab) => tab.key === key);
    if (next === undefined || next === this.#current) return;
    this.#session.stop();
    this.#current = next;
    this.#paint();
    if (!this.#options.panel.hidden) this.#start();
  }

  show(): void {
    const { panel, opener } = this.#options;
    if (!panel.hidden) return;
    panel.hidden = false;
    opener.hidden = true;
    this.#start();
  }

  hide(): void {
    const { panel, opener } = this.#options;
    if (panel.hidden) return;
    this.#session.stop();
    panel.hidden = true;
    opener.hidden = false;
    opener.focus({ preventScroll: true });
  }

  #paint(): void {
    const { panel, tabs } = this.#options;
    for (const entry of tabs) {
      const on = entry === this.#current;
      entry.body.hidden = !on;
      entry.tab.setAttribute("aria-selected", String(on));
      entry.tab.tabIndex = on ? 0 : -1;
      entry.tab.classList.toggle("is-active", on);
    }
    panel.dataset.tab = this.#current.key;
    panel.toggleAttribute("data-reading", this.#current.reading === true);
  }

  #start(): void {
    const { body, load } = this.#current;
    if (load !== undefined) this.#load(body, load);
  }

  #load(body: HTMLElement, load: Load): void {
    body.querySelector("[data-tool-retry]")?.remove();
    body.setAttribute("aria-busy", "true");
    void this.#session.start(
      async (signal) => {
        signal.addEventListener(
          "abort",
          () => body.removeAttribute("aria-busy"),
          { once: true }
        );
        const activate = await load(signal);
        return (current) => {
          body.removeAttribute("aria-busy");
          activate(current);
        };
      },
      () => {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "button button-dense";
        retry.dataset.toolRetry = "";
        retry.textContent = t.toolFailed;
        retry.addEventListener("click", () => {
          this.#current.tab.focus({ preventScroll: true });
          this.#load(body, load);
        });
        body.insertBefore(retry, body.firstChild);
      }
    );
  }
}
