/** 右の 1 枚のパネル (ADR 0123)。タブと開閉は editor-tools.ts、ここは「表示」のタブと節の案内。 */
import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import { EditorTools, type ToolTab } from "./editor-tools";
import type { CodeView } from "../../lib/sketches/view-mode";
import type { SettingKey } from "../settings/definitions";
import type { SettingScope } from "../settings/setting-layers";
import {
  OriginMark,
  ScopeSwitch,
  type SettingsView,
} from "../settings/setting-scope-view";
import {
  isMac,
  shortcutLabel,
  type ShortcutId,
} from "../../lib/ui/shortcut-list";

const t = editorMessages(pageLocale());

function find<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`インスペクタの ${selector} がありません`);
  return element;
}

/** `<select>`。`HTMLSelectElement` は Workers の型と `remove()` が食い違い、そのままでは渡せない。 */
type Picker = HTMLElement & Pick<HTMLSelectElement, "value" | "selectedIndex">;

/** パネルのタブ。 */
type Tab = "work" | "view" | "assets" | "reference" | "readme";
type Section = "work" | "assets" | "share";

export interface InspectorOptions {
  readonly settings: SettingsView;
  readonly view: CodeView;
  onChange(key: SettingKey, value: unknown): void;
  /** 印の × を押した。 */
  onClear(key: SettingKey): void;
  onScope(scope: SettingScope): void;
  onSelectView(next: CodeView): void;
  /** 開いているファイルを整形する。 */
  onFormat(): void;
  /** p5.js の資料の読み込み。「資料」のタブを見せている間だけ動く。 */
  readonly loadReference: ToolTab<Tab>["load"];
  /** 解説の描画。「解説」のタブを見せている間だけ動く。 */
  readonly loadReadme: ToolTab<Tab>["load"];
}

export class Inspector {
  readonly #tools: EditorTools<Tab>;
  readonly #sections = {
    work: find<HTMLElement>("#inspect-work"),
    share: find<HTMLElement>("#share-menu"),
    assets: find<HTMLElement>("#inspect-assets"),
  };
  readonly #assetsCount = find("#inspect-tab-assets small");
  readonly #font = find<Picker>("#inspect-font");
  readonly #deviceFont = find<HTMLInputElement>("#inspect-device-font");
  readonly #deviceFontRow = find("#device-font");
  /** 欄に写してある書体。 */
  #shownFont: string | null = null;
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
  readonly #format = find<HTMLButtonElement>("#format-code");
  readonly #scope: ScopeSwitch;
  readonly #origins = new Map<SettingKey, OriginMark>();
  #view: CodeView;

  #beforeReveal: () => void = () => {};
  constructor(options: InspectorOptions) {
    const { onChange: change, onSelectView: select } = options;
    this.#view = options.view;
    this.#scope = new ScopeSwitch((scope) => options.onScope(scope));
    find("#view-mode-controls").insertAdjacentElement(
      "afterend",
      this.#scope.element
    );
    for (const row of document.querySelectorAll<HTMLElement>(
      "#view-settings [data-setting-key]"
    )) {
      const key = row.dataset.settingKey as SettingKey;
      const origin = new OriginMark(row.dataset.settingName ?? "", () => {
        row.querySelector<HTMLElement>("input, select")?.focus();
        options.onClear(key);
      });
      row.appendChild(origin.element);
      this.#origins.set(key, origin);
    }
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
        tab("readme", "#inspect-readme", {
          reading: true,
          load: options.loadReadme,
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
      if (this.#font.value !== "") {
        this.#deviceFontRow.hidden = true;
        change("fontFamily", this.#font.value);
        return;
      }
      // 端末の書体は、名前を打つまで今の書体のままにする。
      this.#deviceFontRow.hidden = false;
      this.#deviceFont.value = "";
      this.#deviceFont.focus();
    });
    this.#deviceFont.addEventListener("change", () => {
      const family = this.#deviceFont.value.trim();
      if (family !== "") change("fontFamily", family);
    });
    this.#format.addEventListener("click", () => {
      if (this.#format.getAttribute("aria-disabled") !== "true")
        options.onFormat();
    });
    this.#setupShortcuts();
    this.#adapt.addEventListener("change", () =>
      change("adaptTextColor", this.#adapt.checked)
    );
    for (const { input, number, key } of this.#sliders) {
      input.addEventListener("input", () => change(key, input.valueAsNumber));
      number.addEventListener("change", () => {
        // range に任せて範囲と刻みを揃える。消した場合は直前の値に戻す。
        if (number.value !== "") input.value = number.value;
        number.value = input.value;
        change(key, input.valueAsNumber);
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

  /** 「表示」の末尾の「細かい設定」を押したとき。渡すのは、閉じたらフォーカスを返す所。 */
  onOpenSettings(listener: (opener: HTMLElement) => void): void {
    const opener = find("#more-settings");
    opener.addEventListener("click", () => listener(opener));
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

  /** 開いているファイルを整形できるか。できない間も押せて、理由は `title` が言う。 */
  setFormattable(formattable: boolean): void {
    this.#format.setAttribute("aria-disabled", String(!formattable));
    this.#format.title = formattable ? "" : t.cannotFormat;
  }

  /** キーの一覧を、「表示」のタブの中で入れ替えて見せる (#1297)。 */
  #setupShortcuts(): void {
    const mac = isMac();
    for (const key of document.querySelectorAll<HTMLElement>(
      "#inspect-view [data-shortcut]"
    ))
      key.textContent = shortcutLabel(key.dataset.shortcut as ShortcutId, mac);
    const settings = find("#view-settings");
    const list = find("#shortcuts");
    const open = find("#shortcuts-open");
    const close = find("#shortcuts-close");
    const show = (shown: boolean) => {
      settings.hidden = shown;
      list.hidden = !shown;
      open.setAttribute("aria-expanded", String(shown));
    };
    open.addEventListener("click", () => {
      show(true);
      close.focus();
    });
    close.addEventListener("click", () => {
      show(false);
      open.focus();
    });
    // タブを押し直したときは、いつもの設定に戻す。
    find("#inspect-tab-view").addEventListener("click", () => show(false));
  }

  hideOnNarrowScreen(): void {
    if (window.matchMedia("(width <= 540px)").matches) this.#tools.hide();
  }

  sync(
    { values: settings, scope, origin }: SettingsView,
    view: CodeView
  ): void {
    this.#view = view;
    this.#scope.show(scope);
    // ここは画面が狭いので、印はこのスケッチで決めた項目にだけ出す。
    for (const [key, mark] of this.#origins)
      mark.show(origin?.(key) === "sketch" ? "sketch" : undefined);
    const current = !view.code ? "art" : view.split ? "split" : "overlay";
    for (const [key, button] of Object.entries(this.#views)) {
      button.setAttribute("aria-pressed", String(key === current));
      button.classList.toggle("is-active", key === current);
    }
    // 書体が変わったときだけ写す。端末の書体の名前を打っている間に、ほかの設定が変わっても
    // 書きかけを消さない。
    if (settings.fontFamily !== this.#shownFont) {
      this.#shownFont = settings.fontFamily;
      this.#font.value = settings.fontFamily;
      const listed = this.#font.selectedIndex !== -1;
      if (!listed) {
        this.#font.value = "";
        this.#deviceFont.value = settings.fontFamily;
      }
      this.#deviceFontRow.hidden = listed;
    }
    this.#adapt.checked = settings.adaptTextColor;
    for (const { input, number, key } of this.#sliders) {
      input.value = String(settings[key]);
      number.value = input.value;
      const output = input.parentElement?.querySelector("output");
      if (output) output.value = input.value;
    }
  }
}
