/** 展開は各 details が持つ。一括で隠すときにも入力欄やスクロール位置を作り直さない。 */
import { THUMBNAIL_MIME } from "@p5stage/shared";
import type { CodeView } from "../../lib/sketches/view-mode";
import type { EditorSettings } from "../settings/definitions";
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
    input: find<HTMLInputElement>(`[data-param="${key}"]`),
  }));
  readonly #sections = {
    work: find<HTMLDetailsElement>("#inspect-work"),
    share: find<HTMLDetailsElement>("#inspect-share"),
    assets: find<HTMLDetailsElement>("#inspect-assets"),
  };
  readonly #triggers = new Map<HTMLDetailsElement, HTMLElement>();
  readonly #views = {
    overlay: find("#view-overlay"),
    split: find("#view-split"),
    art: find("#view-art"),
  };
  #settings: EditorSettings;
  #view: CodeView;
  #scroll = 0;
  #previewVisible = false;
  #url: string | null = null;
  #capture: (() => Promise<Blob | null>) | null = null;

  constructor(
    settings: EditorSettings,
    view: CodeView,
    change: (next: EditorSettings) => void,
    select: (next: CodeView) => void,
    focusEditor: () => void
  ) {
    this.#settings = settings;
    this.#view = view;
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
        const section =
          event.target instanceof Element
            ? event.target.closest<HTMLDetailsElement>(
                ".inspector-sections > details"
              )
            : null;
        const trigger = section && this.#triggers.get(section);
        if (section && trigger && trigger.checkVisibility()) {
          section.open = false;
          this.#sync();
          trigger.focus();
        } else this.#hide();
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
      change(
        withSetting(
          this.#settings,
          "fontFamily",
          this.#font.value.trim() || this.#settings.fontFamily
        )
      );
    });
    for (const { input, key } of this.#sliders) {
      input.addEventListener("input", () =>
        change(withSetting(this.#settings, key, input.valueAsNumber))
      );
    }
    for (const section of this.#dock.querySelectorAll<HTMLDetailsElement>(
      ".inspector-sections > details"
    )) {
      section.addEventListener("toggle", () => {
        this.#sync();
        if (
          section.open &&
          section.firstElementChild === document.activeElement
        )
          this.#reveal(section);
      });
    }
    new IntersectionObserver(([entry]) => {
      this.#previewVisible = entry?.isIntersecting ?? false;
      if (this.#previewVisible) void this.#showPreview();
    }).observe(find("#view-mode-controls"));
    this.bind("work", find("#project-details"));
    this.sync(settings, view);
  }

  /** 縮小図は見える世代だけ 1 回撮る。通信先は既存の別オリジンのランナーだけ。 */
  preview(capture: () => Promise<Blob | null>): void {
    this.clearPreview();
    this.#capture = capture;
    if (this.#previewVisible) void this.#showPreview();
  }

  clearPreview(): void {
    this.#capture = null;
    for (const img of this.#dock.querySelectorAll(".view-mini img"))
      img.remove();
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#url = null;
  }

  async #showPreview(): Promise<void> {
    const capture = this.#capture;
    if (!capture) return;
    this.#capture = null;
    const image = await capture();
    if (!image || image.type !== THUMBNAIL_MIME) return;
    this.#url = URL.createObjectURL(image);
    for (const mini of this.#dock.querySelectorAll(".view-mini")) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = this.#url;
      mini.insertBefore(img, mini.querySelector("i"));
    }
  }

  section(key: Section): HTMLDetailsElement {
    return this.#sections[key];
  }

  bind(key: Section, trigger: HTMLElement, changed?: () => void): void {
    const section = this.section(key);
    this.#triggers.set(section, trigger);
    trigger.setAttribute("aria-controls", section.id);
    trigger.addEventListener("click", () => this.reveal(key));
    if (changed) section.addEventListener("toggle", changed);
    this.#sync();
  }

  reveal(key: Section): void {
    const section = this.section(key);
    this.#show(true);
    section.open = true;
    section.querySelector("summary")?.focus({ preventScroll: true });
    this.#reveal(section);
    this.#sync();
  }

  #reveal(section: HTMLDetailsElement): void {
    const parent = find(".inspector-sections");
    if (section.offsetHeight > parent.clientHeight)
      section.scrollIntoView({ block: "start" });
    else section.scrollIntoView({ block: "nearest" });
  }

  #sync(): void {
    for (const [section, trigger] of this.#triggers) {
      trigger.setAttribute(
        "aria-expanded",
        String(!this.#dock.hidden && section.open)
      );
    }
  }

  #show(on: boolean): void {
    if (this.#dock.hidden === !on) return;
    const sections = find(".inspector-sections");
    if (!on) this.#scroll = sections.scrollTop;
    this.#dock.hidden = !on;
    this.#open.hidden = on;
    if (on) sections.scrollTop = this.#scroll;
    this.#sync();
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
    for (const [key, button] of Object.entries(this.#views))
      button.setAttribute("aria-pressed", String(key === current));
    find("#inspect-view small").textContent = this.#views[current].textContent;
    find("#inspect-code small").textContent = `${settings.fontSize} px`;
    if (document.activeElement !== this.#font || this.#font.value.trim() === "")
      this.#font.value = settings.fontFamily;
    for (const { input, key } of this.#sliders) {
      input.value = String(settings[key]);
      const output = input.parentElement?.querySelector("output");
      if (output) output.value = input.value;
    }
  }
}
