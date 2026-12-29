/**
 * エディタ設定のパネル。画面右端から出入りするドロワー (#41 の 4)。
 *
 * 宣言テーブル (definitions.ts) を読んでコントロールを組み立てる。項目を足すのは
 * テーブルへの追記だけで済み、ここには項目ごとの分岐を書かない
 * (移植元 canvastage は 886 行の innerHTML 生成で、項目とマークアップが混ざっていた)。
 *
 * スケッチの上に重なるパネルなので、開いている間だけ場所を取り、閉じればボタンだけに
 * なる。
 * 変更は即時に反映する。ライブコーディング中に「適用」を押させると、調整のたびに
 * 手が止まる。
 *
 * **ドロワーの中身は 3 段** (canvastage と同じ): 見出しと閉じるボタン / 項目 /
 * 「既定に戻す」。スクロールするのは真ん中だけで、閉じるボタンと戻すボタンはどれだけ
 * 下まで潜っても同じ場所にある。
 *
 * **項目の群はアコーディオン**。30 項目を一度に広げると、目当ての 1 つを探すのに
 * スクロールが要る。折りたたんだ見出しの列なら全体が 1 画面に収まり、開くのは触る
 * 群だけで済む。
 *
 * **群は 2 つの節に分ける** (#313): 自分の見え方 (今の画面にすぐ効く) と、新しい作品の
 * 既定 (次に作る作品にだけ効く)。効く先の違うものを同じ格で並べない。
 *
 * **開くボタンはアカウントメニューの中** (#87 の段階 5)。設定は書いている間ずっと触る
 * ものではなく、最初に自分の見え方を決めたら以降はほとんど押さない。右上に出したまま
 * にする理由が無いので、同じ「自分の持ち物」であるアカウントメニューへまとめる
 * (作品に属するものは帯の「情報」と「共有」が持つ、という #87 の分け方はそのまま)。
 * 開くボタンはメニューの共通の項目 (scripts/ui/menu.ts の `makeMenuItem`) で作る。
 * 右のパネルの「表示」の末尾からも開ける (#1376)。画面を見ながら変える項目がそこに並ぶので、
 * 残りがあることに気づけるようにする。
 */

import { editorMessages } from "../../lib/i18n/editor";
import { pageLocale } from "../ui/page-locale";
import { ICONS } from "../../lib/ui/icons";
import "../../styles/drawer.css";
import "../../styles/settings-panel.css";
import {
  SETTING_DEFS,
  SETTING_SECTIONS,
  type SettingDef,
  type SettingGroup,
  type SettingKey,
  type SettingSection,
} from "./definitions";
import type { SettingScope } from "./setting-layers";
import {
  OriginMark,
  ScopeSwitch,
  type SettingsView,
} from "./setting-scope-view";
import {
  EDITOR_FILES,
  type EditorFileName,
} from "../../lib/sketches/editor-files";
import { createThemeButton } from "../ui/theme-picker";
import { focusMenuOpener, makeMenuItem, setMenuItemLabel } from "../ui/menu";
import { createDrawerHead } from "../ui/drawer-head";

const locale = pageLocale();
const t = editorMessages(locale);

export interface SettingsPanelOptions {
  /** 項目を変えた。 */
  onChange(key: SettingKey, value: unknown): void;
  /** 「既定に戻す」。このスケッチの側を選んでいれば、このスケッチの設定を外す。 */
  onReset(): void;
  /** 印の × を押した。 */
  onClear(key: SettingKey): void;
  onScope(scope: SettingScope): void;
  /** 設定のファイルを開く。提供していない環境では null。 */
  readonly onOpenFile: ((name: EditorFileName) => void) | null;
}

/** コントロール 1 つ分。値の書き戻しに使う。 */
interface Control {
  readonly input: HTMLInputElement | HTMLSelectElement;
  /** スライダーに添える現在値の表示。数値以外では null。 */
  readonly output: HTMLElement | null;
  readonly origin: OriginMark;
}

export class SettingsPanel {
  readonly #options: SettingsPanelOptions;
  readonly #body: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #controls = new Map<SettingKey, Control>();
  readonly #scope: ScopeSwitch;
  readonly #reset = document.createElement("button");
  #view: SettingsView;
  #open = false;
  /** 閉じたときにフォーカスを返す所。メニューから開いたときは null。 */
  #opener: HTMLElement | null = null;

  constructor(view: SettingsView, options: SettingsPanelOptions) {
    this.#view = view;
    this.#options = options;
    this.#scope = new ScopeSwitch((scope) => options.onScope(scope));

    this.#toggle = makeMenuItem({
      id: "settings-toggle",
      icon: "settings",
      label: t.openSettings,
      onClick: () => this.toggle(),
    });

    this.#body = document.createElement("div");
    this.#body.className = "drawer settings-panel-body";
    this.#body.id = "settings-panel-body";
    this.#body.setAttribute("role", "group");
    this.#body.setAttribute("aria-label", t.settingsPanel);
    this.#toggle.setAttribute("aria-controls", this.#body.id);

    // 項目だけがスクロールする領域。ヘッダとフッタはその外に置く。
    const content = document.createElement("div");
    content.className = "settings-panel-content";
    // 群の id に振る通し番号 (節をまたいで重ならないように、外で数える)。
    let groupIndex = 0;
    for (const section of SETTING_SECTIONS) {
      const groups = section.groups.map((group) =>
        this.#createGroup(group, groupIndex++)
      );
      content.appendChild(this.#createSection(section, groups));
    }
    this.#body.replaceChildren(
      this.#createHeader(),
      this.#scope.element,
      content,
      this.#createFooter()
    );

    // パネルの上で Escape を押したら閉じる。透過エディタの上に乗るパネルなので、
    // 「消して手元を見たい」がすぐ叶うようにする。開くボタンの側は見なくてよい —
    // 開いている間、トグルはメニューの中で閉じられている (押した時点でメニューが
    // 閉じる) ので、そこに Escape が来ることは無い。
    this.#body.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !this.#open) return;
      event.stopPropagation();
      this.close();
    });

    // **ドロワーは画面に対して置くパネルなので、DOM も画面の直下に置く。**
    // 開くボタンが並ぶメニューは z-index で重なりの層を作っており、その中に残すと
    // 全高のパネルがファイルタブや実行ボタンより下に潜る。
    document.body.appendChild(this.#body);
    this.show(view);
    this.#renderChrome();
  }

  /** 見せるものを差し替える。 */
  show(view: SettingsView): void {
    this.#view = view;
    this.#scope.show(view.scope);
    this.#reset.textContent =
      view.scope === "sketch" ? t.clearSketchSettings : t.resetSettings;
    for (const key of this.#controls.keys()) this.#syncControl(key);
  }

  /** アカウントメニューへ差す項目 (開くボタン)。 */
  get menuItem(): HTMLButtonElement {
    return this.#toggle;
  }

  /** 開いて中へフォーカスを移す。閉じたら `opener` へ返す。 */
  openFrom(opener: HTMLElement): void {
    this.open();
    this.#opener = opener;
    this.#body.querySelector<HTMLElement>("button")?.focus();
  }

  open(): void {
    this.#open = true;
    this.#opener = null;
    this.#renderChrome();
  }

  close(): void {
    // 閉じたパネルは `inert` にするので、中にフォーカスが残っていると行き場を失う
    // (キーボードだけの人は画面の先頭まで戻される)。開けた項目へ返す — ただし
    // 項目はアカウントメニューの中にあり、閉じていれば押せない。そのときは
    // メニューの開閉ボタンへ返す (#87 の段階 5)。
    if (this.#body.contains(document.activeElement)) {
      if (this.#opener !== null) this.#opener.focus();
      else focusMenuOpener(this.#toggle);
    }
    this.#open = false;
    this.#renderChrome();
  }

  toggle(): void {
    if (this.#open) this.close();
    else this.open();
  }

  dispose(): void {
    // 開くボタンはメニューの持ち物、ドロワーは body 直下。どちらもこの器の外にあるので
    // 明示的に外す。
    this.#toggle.remove();
    this.#body.remove();
    this.#controls.clear();
  }

  #renderChrome(): void {
    this.#body.classList.toggle("is-open", this.#open);
    // `hidden` では消さない。**出入りを見せるパネル**なので、閉じている間も要素は
    // 残す (CSS が画面の外へ滑らせる)。代わりに `inert` で、見えていない間は
    // フォーカスも読み上げも届かないようにする。
    this.#body.toggleAttribute("inert", !this.#open);
    this.#toggle.setAttribute("aria-expanded", String(this.#open));
    // 開いている項目の目印。
    this.#toggle.classList.toggle("is-active", this.#open);
    setMenuItemLabel(
      this.#toggle,
      this.#open ? t.closeSettings : t.openSettings
    );
  }

  /**
   * ドロワーの見出し行。
   *
   * 閉じるボタンをここに置く。トグル (右上の歯車) は開いている間もそのまま閉じる
   * ボタンだが、全高のパネルに隠れて遠い。**開いたパネルの中に、そのパネルを閉じる
   * ボタンを置く**。
   */
  #createHeader(): HTMLElement {
    return createDrawerHead({
      name: "settings-panel",
      title: t.settings,
      closeLabel: t.closeSettings,
      onClose: () => this.close(),
    });
  }

  /**
   * 節 1 つ (#313)。見出しと注記の下に群を並べる。
   *
   * 見出しの階層は パネル名 (h2) / 節 (h3) / 群 (h4)。見出しの一覧で辿る人にも、
   * どの群がどちらの節に属するかが階層で分かる。
   */
  #createSection(
    section: SettingSection,
    groups: readonly HTMLElement[]
  ): HTMLElement {
    const element = document.createElement("section");
    element.className = "settings-section";

    const heading = document.createElement("h3");
    heading.className = "settings-section-title";
    heading.textContent = section.title[locale];
    element.appendChild(heading);

    if (section.note !== undefined) {
      const note = document.createElement("p");
      note.className = "settings-section-note";
      note.textContent = section.note[locale];
      element.appendChild(note);
    }

    for (const group of groups) element.appendChild(group);
    return element;
  }

  #createGroup(group: SettingGroup, index: number): HTMLElement {
    const section = document.createElement("section");
    section.className = "settings-group";

    const body = document.createElement("div");
    body.className = "settings-group-body";
    // 見出しから指すための id。群には安定した識別子が無いので並びの番号で振る。
    body.id = `settings-group-${index}`;
    if (group.siteTheme === true) {
      body.appendChild(this.#createSiteThemeRow());
    }
    for (const key of group.keys) {
      body.appendChild(this.#createRow(key, SETTING_DEFS[key]));
    }

    // 見出しの無い群は折りたたまない (節の見出しが群の名前を兼ねる — definitions.ts)。
    if (group.title === undefined) {
      section.replaceChildren(body);
      return section;
    }

    // 見出しは見出しのまま押せるようにする (h4 をボタンで置き換えない)。
    // 見出しの一覧で辿る人にとって、群の名前は折りたたんでいても目次のまま。
    const heading = document.createElement("h4");
    heading.className = "settings-group-title";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "settings-group-toggle";
    toggle.setAttribute("aria-controls", body.id);
    toggle.innerHTML = ICONS.expand;
    toggle.prepend(group.title[locale]);
    toggle.addEventListener("click", () => {
      this.#setGroupOpen(section, section.classList.contains("is-collapsed"));
    });
    heading.appendChild(toggle);

    section.replaceChildren(heading, body);
    this.#setGroupOpen(section, group.defaultOpen === true);
    return section;
  }

  /** 群 1 つの開閉。見た目 (クラス) と支援技術への知らせ (aria) を一緒に動かす。 */
  #setGroupOpen(section: HTMLElement, open: boolean): void {
    section.classList.toggle("is-collapsed", !open);
    section
      .querySelector(".settings-group-toggle")
      ?.setAttribute("aria-expanded", String(open));
  }

  #createRow(key: SettingKey, def: SettingDef): HTMLElement {
    // ラベルで包むと、コントロールとの関連付けに id が要らない。
    const row = document.createElement("label");
    row.className = `settings-row settings-row-${def.kind}`;
    // 表示名ではなく設定のキーで行を指せるようにする (E2E の足掛かり)。
    row.dataset.settingKey = key;

    const label = document.createElement("span");
    label.className = "settings-row-label";
    label.id = `setting-${key}`;
    label.textContent = def.label[locale];

    const { input, output } = this.#createControl(key, def);
    // 印の文字を、項目の名前に混ぜない。
    input.setAttribute("aria-labelledby", label.id);
    const origin = new OriginMark(def.label[locale], () => {
      input.focus();
      this.#options.onClear(key);
    });
    this.#controls.set(key, { input, output, origin });

    const head = document.createElement("span");
    head.className = "settings-row-head";
    head.replaceChildren(label, origin.element);
    row.appendChild(head);
    if (output !== null) row.appendChild(output);
    row.appendChild(input);
    return row;
  }

  /**
   * サイトのテーマの行 (#507 / ADR 1298)。
   *
   * 表の設定ではないので `#controls` には入れない — 値は端末の覚え (`localStorage`) が
   * 正本で、アカウントの設定の保存 (`onChange`) にも「既定に戻す」にも乗らない。
   * エディタの設定を既定へ戻したらサイト全体の色まで変わる、ということが無いようにする。
   */
  #createSiteThemeRow(): HTMLElement {
    const row = document.createElement("label");
    row.className = "settings-row";
    row.dataset.settingKey = "siteTheme";
    row.title = t.siteThemeNote;

    const label = document.createElement("span");
    label.className = "settings-row-label";
    label.textContent = t.siteTheme;

    row.replaceChildren(label, createThemeButton());
    return row;
  }

  #createControl(
    key: SettingKey,
    def: SettingDef
  ): Pick<Control, "input" | "output"> {
    if (def.kind === "enum") {
      const select = document.createElement("select");
      // 同じ見出しが続く選択肢は 1 つの `<optgroup>` にまとめる (ライセンスの「その他」— #395)。
      let group: HTMLOptGroupElement | null = null;
      for (const option of def.options) {
        const element = document.createElement("option");
        element.value = option.value;
        element.textContent = option.label[locale];
        if (option.group === undefined) {
          group = null;
          select.appendChild(element);
          continue;
        }
        if (group === null || group.label !== option.group[locale]) {
          group = document.createElement("optgroup");
          group.label = option.group[locale];
          select.appendChild(group);
        }
        group.appendChild(element);
      }
      select.addEventListener("change", () =>
        this.#options.onChange(key, select.value)
      );
      return { input: select, output: null };
    }

    const input = document.createElement("input");
    switch (def.kind) {
      case "number": {
        input.type = "range";
        input.min = `${def.min}`;
        input.max = `${def.max}`;
        input.step = `${def.step}`;
        const output = document.createElement("output");
        output.className = "settings-row-value";
        input.addEventListener("input", () =>
          this.#options.onChange(key, input.valueAsNumber)
        );
        return { input, output };
      }
      case "boolean":
        input.type = "checkbox";
        input.addEventListener("change", () =>
          this.#options.onChange(key, input.checked)
        );
        return { input, output: null };
      case "color":
        input.type = "color";
        input.addEventListener("input", () =>
          this.#options.onChange(key, input.value)
        );
        return { input, output: null };
      case "text":
        input.type = "text";
        if (def.placeholder !== undefined) input.placeholder = def.placeholder;
        // 入力のたびに反映すると、打っている途中の不完全な値が検証で既定へ
        // 倒され、フォント名が勝手に戻る。確定してから当てる。
        input.addEventListener("change", () =>
          this.#options.onChange(key, input.value)
        );
        return { input, output: null };
    }
  }

  #createFooter(): HTMLElement {
    const footer = document.createElement("div");
    footer.className = "settings-panel-footer";

    const { onOpenFile } = this.#options;
    if (onOpenFile !== null) {
      const files = document.createElement("div");
      files.className = "settings-panel-files";
      files.setAttribute("role", "group");
      files.setAttribute("aria-label", t.settingsFiles);
      for (const name of EDITOR_FILES) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.settingsFile = name;
        button.textContent = name;
        button.addEventListener("click", () => onOpenFile(name));
        files.appendChild(button);
      }
      footer.appendChild(files);
    }

    this.#reset.type = "button";
    this.#reset.className = "settings-panel-reset";
    this.#reset.addEventListener("click", () => this.#options.onReset());
    footer.appendChild(this.#reset);
    return footer;
  }

  /** コントロールに現在値を書き戻す (既定に戻したときと、値の表示の更新)。 */
  #syncControl(key: SettingKey): void {
    const control = this.#controls.get(key);
    if (control === undefined) return;
    // キーごとのリテラル型ではなく、共通の形として見る (`unit` の有無を問わない)。
    const def: SettingDef = SETTING_DEFS[key];
    const value = this.#view.values[key];
    control.origin.show(this.#view.origin?.(key));

    if (control.input instanceof HTMLSelectElement) {
      control.input.value = `${value}`;
      return;
    }
    if (def.kind === "boolean") {
      control.input.checked = value === true;
      return;
    }
    control.input.value = `${value}`;
    if (control.output !== null) {
      control.output.textContent =
        def.kind === "number" && def.unit !== undefined
          ? `${value}${def.unit}`
          : `${value}`;
    }
  }
}
