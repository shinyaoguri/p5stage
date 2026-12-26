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

interface Tool {
  panel: HTMLElement;
  opener: HTMLElement;
  close: HTMLElement;
  body: HTMLElement;
  load?: Load;
}

/** 入口と本文は初回に一度だけ登録。文書に残した本文が入力値とスクロールを持つ。 */
export class EditorTools {
  readonly #session = new ToolSession();
  #active?: Tool;

  register(tool: Tool): void {
    const { panel, opener, close } = tool;
    drawFrame(panel, "inspector");
    opener.addEventListener("click", () => {
      this.show(tool);
      close.focus({ preventScroll: true });
    });
    close.addEventListener("click", () => this.hide(tool));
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
      this.hide(tool);
    });
    if (!panel.hidden) this.show(tool);
  }

  show(tool: Tool): void {
    if (this.#active === tool) return;
    if (this.#active) this.hide(this.#active, false);
    this.#active = tool;
    tool.panel.hidden = false;
    tool.opener.hidden = true;
    if (tool.load) this.#load(tool, tool.load);
  }

  hide(tool: Tool, restore = true): void {
    if (this.#active !== tool) return;
    this.#session.stop();
    this.#active = undefined;
    tool.panel.hidden = true;
    tool.opener.hidden = false;
    if (restore) tool.opener.focus({ preventScroll: true });
  }

  #load(tool: Tool, load: Load): void {
    const { body } = tool;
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
          tool.close.focus({ preventScroll: true });
          this.#load(tool, load);
        });
        body.insertBefore(retry, body.firstChild);
      }
    );
  }
}
