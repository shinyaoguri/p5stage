/** 右の 1 枚のパネル (ADR 0123)。タブと開閉は editor-tools.ts、ここは「表示」のタブと節の案内。 */
import { EditorTools, type ToolTab } from "./editor-tools";
import type { CodeView } from "../../lib/sketches/view-mode";
import { SETTING_DEFS, type EditorSettings } from "../settings/definitions";
import { withSetting } from "../settings/settings";

function find<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`インスペクタの ${selector} がありません`);
  return element;
}

/** パネルのタブ。 */
type Tab = "work" | "view" | "assets" | "reference";
type Section = "work" | "assets" | "share";

export interface InspectorOptions {
  readonly settings: EditorSettings;
  readonly view: CodeView;
  onChange(next: EditorSettings): void;
  onSelectView(next: CodeView): void;
  /** p5.js の資料の読み込み。「資料」のタブを見せている間だけ動く。 */
  readonly loadReference: ToolTab<Tab>["load"];
}

export class Inspector {
  readonly #tools: EditorTools<Tab>;
  readonly #sections = {
    work: find<HTMLElement>("#inspect-work"),
    share: find<HTMLElement>("#share-menu"),
    assets: find<HTMLElement>("#inspect-assets"),
  };
  readonly #assetsCount = find("#inspect-tab-assets small");
  readonly #font = find<HTMLInputElement>("#inspect-font");
  readonly #sliders = (
    ["fontSize", "lineHeight", "textShadowBlur"] as const
  ).map((key) => ({
    key,
    number: find<HTMLInputElement>(`[data-number="${key}"]`),
    input: find<HTMLInputElement>(`[data-param="${key}"]`),
  }));
  readonly #adapt = find<HTMLInputElement>("#inspect-adapt-color");
  readonly #views = {
    overlay: find("#view-overlay"),
    split: find("#view-split"),
    art: find("#view-art"),
  };
  #settings: EditorSettings;
  #view: CodeView;

  #beforeReveal: () => void = () => {};
  constructor(options: InspectorOptions) {
    const { onChange: change, onSelectView: select } = options;
    this.#settings = options.settings;
    this.#view = options.view;
    const tab = (
      key: Tab,
      body: string,
      rest: Partial<ToolTab<Tab>> = {}
    ): ToolTab<Tab> => ({
      key,
      tab: find(`#inspect-tab-${key}`),
      body: find(body),
      ...rest,
    });
    this.#tools = new EditorTools<Tab>({
      panel: find("#inspector"),
      opener: find("#inspect-open"),
      close: find("#inspect-close"),
      tabs: [
        tab("work", "#inspect-work"),
        tab("view", "#inspect-view"),
        tab("assets", "#inspect-assets"),
        tab("reference", "#reference", {
          reading: true,
          load: options.loadReference,
        }),
      ],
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
    this.#adapt.addEventListener("change", () =>
      change(withSetting(this.#settings, "adaptTextColor", this.#adapt.checked))
    );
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
    this.sync(options.settings, options.view);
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

  /** その節のあるタブを見せ、最初に触る所へフォーカスを移す。 */
  reveal(key: Section): void {
    this.#beforeReveal();
    this.#tools.select(key === "assets" ? "assets" : "work");
    this.#tools.show();
    const target = {
      work: "#project-name",
      share: "#share-live:not([hidden])",
      assets: ".assets-drop",
    }[key];
    const element = document.querySelector<HTMLElement>(target);
    element?.scrollIntoView({ block: "nearest" });
    element?.focus({ preventScroll: true });
  }

  /** 使っているアセットの数を、タブの名前の横に出す。無ければ出さない。 */
  setAssetsCount(text: string | null): void {
    this.#assetsCount.hidden = text === null;
    this.#assetsCount.textContent = text ?? "";
  }

  hideOnNarrowScreen(): void {
    if (window.matchMedia("(width <= 540px)").matches) this.#tools.hide();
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
    this.#adapt.checked = settings.adaptTextColor;
    for (const { input, number, key } of this.#sliders) {
      input.value = String(settings[key]);
      number.value = input.value;
      const output = input.parentElement?.querySelector("output");
      if (output) output.value = input.value;
    }
  }
}
