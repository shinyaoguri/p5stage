/**
 * 自分の CSS とスクリプトを書く面 (#491 / ADR 0073 決定 2)。
 *
 * 右から被せるドロワーで、左のエディタの変化を見ながら書く。設定のドロワーと同じ外枠で、同時には
 * 開かない (開け閉めはページ側がそろえる)。Monaco の欄は、初めて開いたときに作る。
 *
 * - CSS は打つとすぐ効く
 * - スクリプトは既定で無効。初めて有効にするときに確かめる。動いているものは取り消せないので、
 *   直した分と止めた分は読み込み直してから効く
 */

import "../../styles/button.css";
import "../../styles/custom-panel.css";
import "../../styles/drawer.css";
import "../../styles/file-tabs.css";

import { editorMessages } from "../../lib/i18n/editor";
import { monaco, typescriptDefaults } from "../editor/monaco";
import { isRunShortcut } from "../editor/run-shortcut";
import type { EditorSettings } from "../settings/definitions";
import { editorOptionsFor, modelOptionsFor } from "../settings/editor-options";
import { askConfirm } from "../ui/confirm-dialog";
import { createDrawerHead } from "../ui/drawer-head";
import { pageLocale } from "../ui/page-locale";
import {
  CUSTOM_FILE_NAME,
  exportCustom,
  importCustom,
  MAX_CUSTOM_FILE_BYTES,
  type EditorCustom,
  type ImportedCustom,
} from "./custom";

const t = editorMessages(pageLocale());

const TABS = ["css", "script"] as const;
type Tab = (typeof TABS)[number];

const TAB_LABELS: Record<Tab, string> = {
  css: t.customCss,
  script: t.customScript,
};

/**
 * スクリプトは TypeScript のモデルとして開く。JavaScript にすると作品のコードと同じ言語サービスに入り、
 * 互いの名前が補完に混ざる。
 */
const TAB_LANGUAGES: Record<Tab, string> = {
  css: "css",
  script: "typescript",
};

/** 欄の文字の大きさ。作品のコードの大きさを変えていても、狭い面では読める量を保つ。 */
const FONT_SIZE_PX = 13;

export interface CustomPanelOptions {
  readonly custom: EditorCustom;
  readonly settings: EditorSettings;
  /** セーフモードか。書けるが、当てない。 */
  readonly safe: boolean;
  /** このページで動かしたスクリプト。動かしていなければ null。 */
  readonly ran: string | null;
  /** 書き換えた。渡すのは変えた項目だけ。 */
  onChange(patch: Partial<EditorCustom>): void;
  onImport(imported: ImportedCustom): void;
  /** スクリプトを動かす。このページでまだ動かしていないときだけ呼ぶ。 */
  onRunScript(source: string): void;
  onReload(): void;
  /** ⌘/Ctrl+Enter が押された。作品を実行する。 */
  onRunSketch(): void;
  onNotice(message: string, kind: "success" | "error"): void;
}

export class CustomPanel {
  readonly #options: CustomPanelOptions;
  readonly #panel: HTMLElement;
  readonly #tabs = new Map<Tab, HTMLButtonElement>();
  readonly #code: HTMLElement;
  readonly #enabled: HTMLInputElement;
  /** 「動かす」の入り切り。スクリプトのタブだけに出す。 */
  readonly #switch: HTMLLabelElement;
  readonly #reload: HTMLButtonElement;
  #editor: monaco.editor.IStandaloneCodeEditor | null = null;
  readonly #models = new Map<Tab, monaco.editor.ITextModel>();
  #custom: EditorCustom;
  #settings: EditorSettings;
  #ran: string | null;
  #tab: Tab = "css";
  #open = false;
  #opener: HTMLElement | null = null;
  /** 外から中身を差し替えている間は、打鍵として扱わない。 */
  #replacing = false;

  constructor(options: CustomPanelOptions) {
    this.#options = options;
    this.#custom = options.custom;
    this.#settings = options.settings;
    this.#ran = options.ran;

    this.#panel = document.createElement("div");
    this.#panel.className = "drawer custom-panel";
    this.#panel.id = "custom-panel";
    this.#panel.setAttribute("role", "group");
    this.#panel.setAttribute("aria-label", t.custom);

    this.#code = document.createElement("div");
    this.#code.className = "custom-panel-code";
    this.#code.id = "custom-code";
    this.#code.setAttribute("role", "tabpanel");

    this.#enabled = document.createElement("input");
    this.#enabled.type = "checkbox";
    this.#enabled.id = "custom-script-enabled";
    this.#enabled.setAttribute("role", "switch");
    this.#enabled.addEventListener("change", () => void this.#toggleScript());
    this.#switch = document.createElement("label");
    this.#switch.className = "custom-panel-switch";
    this.#switch.replaceChildren(t.customEnable, this.#enabled);

    this.#reload = this.#button("custom-reload", t.customReload, () =>
      options.onReload()
    );
    this.#reload.classList.add("button-primary");

    this.#panel.replaceChildren(
      createDrawerHead({
        name: "custom-panel",
        title: t.custom,
        closeLabel: t.customClose,
        onClose: () => this.close(),
      }),
      this.#createTabs(),
      this.#code,
      this.#createFooter()
    );
    this.#panel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.#open) return;
      event.stopPropagation();
      this.close();
    });
    document.body.appendChild(this.#panel);
    this.#render();
  }

  /** 開いて書ける所へフォーカスを移す。閉じたら `opener` へ返す。 */
  openFrom(opener: HTMLElement): void {
    this.#open = true;
    this.#opener = opener;
    this.#createEditor();
    this.#render();
    this.#editor?.focus();
  }

  close(): void {
    if (!this.#open) return;
    if (this.#panel.contains(document.activeElement)) this.#opener?.focus();
    this.#open = false;
    this.#render();
  }

  /** 別のタブかファイルから来た中身に揃える。 */
  setCustom(custom: EditorCustom): void {
    this.#custom = custom;
    this.#replacing = true;
    for (const [tab, model] of this.#models)
      if (model.getValue() !== custom[tab]) model.setValue(custom[tab]);
    this.#replacing = false;
    this.#render();
  }

  applySettings(settings: EditorSettings): void {
    this.#settings = settings;
    this.#editor?.updateOptions(this.#editorOptions());
    for (const model of this.#models.values())
      model.updateOptions(modelOptionsFor(settings));
  }

  #update(patch: Partial<EditorCustom>): void {
    this.#custom = { ...this.#custom, ...patch };
    this.#options.onChange(patch);
    this.#render();
  }

  /**
   * 読み込み直さないと効かない変更があるか。止めたか、動かした後に書き換えた。
   */
  #stale(): boolean {
    if (this.#options.safe) return false;
    return this.#custom.scriptEnabled
      ? this.#ran !== this.#custom.script
      : this.#ran !== null;
  }

  async #toggleScript(): Promise<void> {
    if (!this.#enabled.checked) {
      this.#update({ scriptEnabled: false });
      return;
    }
    if (!this.#custom.scriptAcknowledged) {
      // 確かめている間は、まだ入っていない。
      this.#render();
      const confirmed = await askConfirm({
        title: t.customEnableTitle,
        body: t.customEnableBody,
        confirmLabel: t.customEnable,
        danger: true,
      });
      if (!confirmed) return;
    }
    if (this.#ran === null && !this.#options.safe) {
      this.#ran = this.#custom.script;
      this.#options.onRunScript(this.#custom.script);
    }
    this.#update({ scriptEnabled: true, scriptAcknowledged: true });
  }

  #select(tab: Tab): void {
    this.#tab = tab;
    this.#editor?.setModel(this.#models.get(tab) ?? null);
    this.#render();
  }

  #render(): void {
    this.#panel.classList.toggle("is-open", this.#open);
    this.#panel.toggleAttribute("inert", !this.#open);
    for (const [tab, button] of this.#tabs) {
      const selected = tab === this.#tab;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    this.#code.setAttribute("aria-labelledby", `custom-tab-${this.#tab}`);
    this.#switch.hidden = this.#tab !== "script";
    this.#enabled.checked = this.#custom.scriptEnabled;
    this.#reload.hidden = !this.#stale();
  }

  #createTabs(): HTMLElement {
    const row = document.createElement("div");
    row.className = "custom-panel-tabs";
    const list = document.createElement("div");
    list.className = "file-tabs";
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-label", t.custom);
    for (const tab of TABS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "file-tab";
      button.id = `custom-tab-${tab}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", this.#code.id);
      const name = document.createElement("span");
      name.className = "file-tab-name";
      name.textContent = TAB_LABELS[tab];
      button.appendChild(name);
      button.addEventListener("click", () => {
        this.#select(tab);
        this.#editor?.focus();
      });
      this.#tabs.set(tab, button);
      list.appendChild(button);
    }
    list.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      this.#select(this.#tab === "css" ? "script" : "css");
      this.#tabs.get(this.#tab)?.focus();
    });
    row.replaceChildren(list, this.#switch);
    return row;
  }

  #createFooter(): HTMLElement {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.id = "custom-import-file";
    picker.accept = ".json,application/json";
    picker.hidden = true;
    picker.addEventListener("change", () => {
      const file = picker.files?.[0];
      // 同じファイルを選び直しても `change` が来るようにする。
      picker.value = "";
      if (file !== undefined) void this.#import(file);
    });
    const footer = document.createElement("div");
    footer.className = "custom-panel-footer";
    footer.replaceChildren(
      this.#button("custom-export", t.customExport, () => this.#export()),
      this.#button("custom-import", t.customImport, () => picker.click()),
      picker,
      this.#reload
    );
    return footer;
  }

  #button(id: string, label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-dense";
    button.id = id;
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  #export(): void {
    const url = URL.createObjectURL(
      new Blob([exportCustom(this.#settings, this.#custom)], {
        type: "application/json",
      })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = CUSTOM_FILE_NAME;
    link.click();
    // 押した直後に取り消すと、保存が始まらないブラウザがある。
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async #import(file: File): Promise<void> {
    const imported =
      file.size > MAX_CUSTOM_FILE_BYTES
        ? null
        : importCustom(await file.text().catch(() => ""));
    if (imported === null) {
      this.#options.onNotice(t.customImportFailed, "error");
      return;
    }
    const confirmed = await askConfirm({
      title: t.customImportTitle,
      body: t.customImportBody,
      confirmLabel: t.customReplace,
      danger: true,
    });
    if (!confirmed) return;
    this.#options.onImport(imported);
    this.setCustom(imported.custom);
    this.#options.onNotice(t.customImported, "success");
  }

  #editorOptions(): monaco.editor.IEditorOptions {
    const options = editorOptionsFor(this.#settings);
    // 配色は Monaco 全体で 1 つなので、作品のコードの欄が決めたものに任せる。
    delete options.theme;
    return {
      ...options,
      fontSize: FONT_SIZE_PX,
      lineHeight: this.#settings.lineHeight * FONT_SIZE_PX,
      lineNumbers: "off",
      wordWrap: "on",
      stickyScroll: { enabled: false },
    };
  }

  #createEditor(): void {
    if (this.#editor !== null) return;
    // 書いているのは JavaScript なので、型の誤りは指摘しない。
    typescriptDefaults.setDiagnosticsOptions({
      ...typescriptDefaults.getDiagnosticsOptions(),
      noSemanticValidation: true,
    });
    for (const tab of TABS) {
      const model = monaco.editor.createModel(
        this.#custom[tab],
        TAB_LANGUAGES[tab],
        monaco.Uri.from({
          scheme: "inmemory",
          authority: "custom",
          path: `/${tab}`,
        })
      );
      model.updateOptions(modelOptionsFor(this.#settings));
      model.onDidChangeContent(() => {
        if (this.#replacing) return;
        this.#update({ [tab]: model.getValue() });
      });
      this.#models.set(tab, model);
    }
    this.#editor = monaco.editor.create(this.#code, {
      ...this.#editorOptions(),
      model: this.#models.get(this.#tab) ?? null,
      ariaLabel: t.customOpen,
      automaticLayout: true,
      minimap: { enabled: false },
      glyphMargin: false,
      lineDecorationsWidth: 0,
      renderLineHighlight: "none",
      overviewRulerLanes: 0,
      contextmenu: false,
      // 補完の一覧がドロワーの端で切れないようにする。
      fixedOverflowWidgets: true,
    });
    this.#editor.onKeyDown((event) => {
      if (!isRunShortcut(event.browserEvent)) return;
      event.preventDefault();
      event.stopPropagation();
      this.#options.onRunSketch();
    });
  }
}
