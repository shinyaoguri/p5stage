/** 画面を覆う一枚の操作面。隠しても入力とスクロール位置を保つ。 */
import { drawFrame } from "../ui/frame";
import { createColorSchemeSelect } from "../ui/color-scheme";
import type { CodeView } from "../../lib/sketches/view-mode";
import { SETTING_DEFS, type EditorSettings } from "../settings/definitions";
import { withSetting } from "../settings/settings";

function find<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`インスペクタの ${selector} がありません`);
  return element;
}

type Section = "work" | "assets" | "share";

export class Inspector {
  readonly #root = find("#editor-root");
  readonly #dock = find("#inspector");
  readonly #open = find("#inspect-open");
  readonly #close = find("#inspect-close");
  readonly #project = find("#project-screen");
  readonly #exit = find("#exit-screen");
  readonly #font = find<HTMLInputElement>("#inspect-font");
  readonly #sliders = (
    ["fontSize", "lineHeight", "textShadowBlur"] as const
  ).map((key) => ({
    key,
    number: find<HTMLInputElement>(`[data-number="${key}"]`),
    input: find<HTMLInputElement>(`[data-param="${key}"]`),
  }));
  readonly #sections = {
    work: find<HTMLElement>("#inspect-work"),
    share: find<HTMLElement>("#inspect-share"),
    assets: find<HTMLElement>("#inspect-assets"),
  };
  readonly #views = {
    overlay: find("#view-overlay"),
    split: find("#view-split"),
    art: find("#view-art"),
  };
  #settings: EditorSettings;
  #view: CodeView;
  #scroll = 0;
  #beforeReveal: () => void = () => {};
  constructor(
    settings: EditorSettings,
    view: CodeView,
    change: (next: EditorSettings) => void,
    select: (next: CodeView) => void,
    focusEditor: () => void
  ) {
    this.#settings = settings;
    this.#view = view;
    drawFrame(this.#dock, { bordered: true });
    const theme = createColorSchemeSelect();
    theme.setAttribute("aria-label", "明暗");
    find("#inspect-theme").appendChild(theme);
    find("#inspect-side").addEventListener("click", () =>
      this.#dock.toggleAttribute("data-left")
    );
    this.#open.addEventListener("click", () => {
      this.#show(true);
      this.#close.focus();
    });
    this.#close.addEventListener("click", () => this.#hide());
    this.#project.addEventListener("click", () => {
      this.#root.toggleAttribute("data-projecting", true);
      if (this.#view.code) focusEditor();
      else this.#exit.focus();
    });
    this.#exit.addEventListener("click", () => this.#restore());
    window.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key !== "Escape" ||
          !this.#root.hasAttribute("data-projecting") ||
          document.querySelector("dialog[open]")
        )
          return;
        event.stopPropagation();
        event.preventDefault();
        this.#restore();
      },
      true
    );
    this.#dock.addEventListener("keydown", (event) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(":popover-open,dialog[open]")
      ) {
        event.stopPropagation();
        this.#hide();
      }
    });
    this.#views.overlay.addEventListener("click", () =>
      select({ code: true, split: false })
    );
    this.#views.split.addEventListener("click", () =>
      select({ code: true, split: true })
    );
    this.#views.art.addEventListener("click", () =>
      select({ ...this.#view, code: false })
    );
    this.#font.addEventListener("change", () => {
      const family = this.#font.value.trim();
      change(
        withSetting(
          this.#settings,
          "fontFamily",
          family === "M PLUS 1 Code"
            ? SETTING_DEFS.fontFamily.default
            : family || this.#settings.fontFamily
        )
      );
    });
    for (const { input, number, key } of this.#sliders) {
      input.addEventListener("input", () =>
        change(withSetting(this.#settings, key, input.valueAsNumber))
      );
      number.addEventListener("change", () => {
        // range に任せて範囲と刻みを揃える。消した場合は直前の値に戻す。
        if (number.value !== "") input.value = number.value;
        number.value = input.value;
        change(withSetting(this.#settings, key, input.valueAsNumber));
      });
    }
    this.sync(settings, view);
  }

  section(key: Section): HTMLElement {
    return this.#sections[key];
  }

  /**
   * 節を見せる前に呼ぶ処理を決める。設定のドロワーを閉じるのに使う (#1005): どちらも
   * 右端に出て、設定は外側を押しても閉じないので、開いたままだと見せた節に被さって隠す。
   */
  onReveal(listener: () => void): void {
    this.#beforeReveal = listener;
  }

  reveal(key: Section): void {
    this.#beforeReveal();
    this.#show(true);
    const section = this.section(key);
    section.scrollIntoView({ block: "start" });
    section
      .querySelector<HTMLElement>(
        "input[type=text], .assets-drop, .menu-body button:not([hidden])"
      )
      ?.focus({ preventScroll: true });
  }

  hideOnNarrowScreen(): void {
    if (window.matchMedia("(width <= 540px)").matches) this.#hide();
  }

  #show(on: boolean): void {
    if (this.#dock.hidden === !on) return;
    const sections = find(".inspector-sections");
    if (!on) this.#scroll = sections.scrollTop;
    this.#dock.hidden = !on;
    this.#open.hidden = on;
    if (on) sections.scrollTop = this.#scroll;
  }

  #hide(): void {
    this.#show(false);
    this.#open.focus();
  }

  #restore(): void {
    this.#root.removeAttribute("data-projecting");
    this.#project.focus({ preventScroll: true });
  }

  sync(settings: EditorSettings, view: CodeView): void {
    this.#view = view;
    this.#settings = settings;
    const current = !view.code ? "art" : view.split ? "split" : "overlay";
    for (const [key, button] of Object.entries(this.#views)) {
      button.setAttribute("aria-pressed", String(key === current));
      button.classList.toggle("is-active", key === current);
    }
    if (document.activeElement !== this.#font || this.#font.value.trim() === "")
      this.#font.value =
        settings.fontFamily === SETTING_DEFS.fontFamily.default
          ? "M PLUS 1 Code"
          : settings.fontFamily;
    for (const { input, number, key } of this.#sliders) {
      input.value = String(settings[key]);
      number.value = input.value;
      const output = input.parentElement?.querySelector("output");
      if (output) output.value = input.value;
    }
  }
}
