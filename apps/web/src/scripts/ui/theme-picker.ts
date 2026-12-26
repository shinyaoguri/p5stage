/**
 * テーマを選ぶ画面 (#1298 / ADR 1298)。
 *
 * 用意したテーマと「自分の色」をタイルで並べ、選んだその場で後ろのページに当てる。
 * ページを見ながら選ぶので、ダイアログで覆わず、右下に `popover` で出す。開くボタンは
 * フッター・帯の右端のメニュー・エディタの設定とインスペクタにあり、どれも同じ 1 枚を開く。
 */
import "../../styles/drawer.css";
import "../../styles/theme-picker.css";

import {
  CUSTOM_THEME_ID,
  THEME_CHANGE_EVENT,
  THEME_COLOR_NAMES,
  themeColors,
  themeLabel,
  themeTokens,
  type ThemeChoice,
  type ThemeColorName,
  type ThemeColors,
  type ThemeId,
} from "../../lib/theme";
import { themeMessages } from "../../lib/i18n/theme";
import { THEMES, THEME_GROUPS } from "../../lib/theme-presets";
import { HEX_COLOR } from "../../lib/ui/color";
import { createDrawerHead } from "./drawer-head";
import { drawFrame } from "./frame";
import { pageLocale } from "./page-locale";
import { setTheme, currentTheme } from "./page-theme";

const locale = pageLocale();
const t = themeMessages(locale);

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.replaceChildren(...children);
  return node;
}

/** テーマのタイル。見本はそのテーマの地に、文字と主色を載せる。 */
function createTile(id: ThemeId, group: string) {
  const input = element("input", "theme-tile-input");
  input.type = "radio";
  input.name = group;
  input.value = id;

  const letter = element(
    "span",
    "theme-tile-letter",
    locale === "en" ? "A" : "あ"
  );
  const accent = element("span", "theme-tile-accent");
  const sample = element("span", "theme-tile-sample", letter, accent);
  sample.setAttribute("aria-hidden", "true");
  const root = element(
    "label",
    "theme-tile",
    input,
    sample,
    element("span", "theme-tile-name", themeLabel(id, locale))
  );
  return {
    root,
    input,
    paint(colors: ThemeColors): void {
      const tokens = themeTokens(colors);
      sample.style.backgroundColor = tokens.bg;
      letter.style.color = tokens.fg;
      accent.style.backgroundColor = tokens.accent;
    },
  };
}

/** 「自分の色」の 1 色。色の見本からも、色の番号 (`#rrggbb`) からも決められる。 */
function createColorRow(
  name: ThemeColorName,
  onChange: (color: string) => void
) {
  const label = t[name];
  const picker = element("input", "theme-color-picker");
  picker.type = "color";
  picker.setAttribute("aria-label", label);
  const code = element("input", "field field-dense theme-color-code");
  code.type = "text";
  code.maxLength = 7;
  code.spellcheck = false;
  code.autocomplete = "off";
  code.setAttribute("aria-label", t.colorCode(label));
  const note = element("p", "theme-color-note");
  note.setAttribute("aria-live", "polite");
  let shown = "";

  picker.addEventListener("input", () => onChange(picker.value));
  code.addEventListener("change", () => {
    const typed = code.value.trim();
    const color = typed.startsWith("#") ? typed : `#${typed}`;
    if (HEX_COLOR.test(color)) onChange(color.toLowerCase());
    else code.value = shown;
  });
  return {
    root: element(
      "div",
      "theme-color",
      element("span", "theme-color-label", label),
      picker,
      code,
      note
    ),
    render(color: string, used: string): void {
      shown = color;
      picker.value = color;
      code.value = color;
      note.textContent = used === color ? "" : t.adjusted(used);
      note.hidden = used === color;
    },
  };
}

let pickers = 0;

/** 選ぶ画面の中身。見本帳にも同じものを置く。 */
export function createThemePicker(): HTMLElement {
  let choice: ThemeChoice = currentTheme();
  const group = `theme-${pickers++}`;
  const ids: ThemeId[] = [...THEMES.map(({ id }) => id), CUSTOM_THEME_ID];
  const tiles = ids.map((id) => {
    const tile = createTile(id, group);
    tile.input.addEventListener("change", () => {
      setTheme({
        id,
        // はじめて「自分の色」を選んだときは、いまのテーマの色から始める。
        custom:
          choice.custom ??
          (id === CUSTOM_THEME_ID ? themeColors(choice) : null),
      });
      // 下にはみ出して出ると、色を決める欄が増えたことに気付けない。
      if (id === CUSTOM_THEME_ID) colors.scrollIntoView({ block: "nearest" });
    });
    return { id, ...tile };
  });
  const rows = THEME_COLOR_NAMES.map((name) => ({
    name,
    ...createColorRow(name, (color) =>
      setTheme({
        id: CUSTOM_THEME_ID,
        custom: { ...themeColors(choice), [name]: color },
      })
    ),
  }));

  const tileOf = (id: ThemeId) => tiles.find((tile) => tile.id === id)!.root;
  const groups = Object.entries(THEME_GROUPS).map(([key, label]) => {
    const heading = element("p", "theme-group-title", label[locale]);
    heading.setAttribute("aria-hidden", "true");
    const grid = element(
      "div",
      "theme-tiles",
      ...THEMES.filter(({ group }) => group === key).map(({ id }) => tileOf(id))
    );
    const section = element("div", "theme-group", heading, grid);
    section.setAttribute("role", "group");
    section.setAttribute("aria-label", label[locale]);
    return section;
  });
  const custom = tileOf(CUSTOM_THEME_ID);
  custom.classList.add("theme-tile-custom");
  const list = element("div", "theme-groups", ...groups, custom);
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", t.theme);
  const colors = element(
    "div",
    "theme-colors",
    ...rows.map(({ root }) => root)
  );

  const render = (): void => {
    choice = currentTheme();
    const mine = choice.custom ?? themeColors(choice);
    for (const { id, input, paint } of tiles) {
      input.checked = id === choice.id;
      paint(themeColors({ id, custom: mine }));
    }
    const tokens = themeTokens(mine);
    for (const { name, render } of rows) render(mine[name], tokens[name]);
    colors.hidden = choice.id !== CUSTOM_THEME_ID;
  };
  render();
  window.addEventListener(THEME_CHANGE_EVENT, render);
  return element("div", "theme-picker", list, colors);
}

let panel: HTMLElement | null = null;

/** どのボタンからも開く 1 枚。はじめてボタンを結ぶときに作る。 */
function themePanel(): HTMLElement {
  if (panel !== null) return panel;
  const created = element("div", "theme-panel");
  created.id = "theme-panel";
  created.popover = "auto";
  created.setAttribute("role", "dialog");
  created.setAttribute("aria-label", t.theme);
  created.replaceChildren(
    createDrawerHead({
      title: t.theme,
      closeLabel: t.close,
      name: "theme-panel",
      onClose: () => created.hidePopover(),
    }),
    createThemePicker()
  );
  document.body.appendChild(created);
  drawFrame(created, "menu");

  created.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState !== "open") return;
    created
      .querySelector<HTMLInputElement>(".theme-tile-input:checked")
      ?.focus();
  });
  created.addEventListener("keydown", (event) => {
    // 閉じるのはブラウザ。後ろの画面 (ダイアログ・Monaco) の Esc の受け手には渡さない。
    if (event.key === "Escape") event.stopPropagation();
  });
  // 実行 iframe の上を押したときは、この文書にイベントが来ない。色を選ぶ小窓でも窓の
  // フォーカスは外れるので、iframe に移ったときだけ閉じる。
  window.addEventListener("blur", () => {
    if (
      document.activeElement instanceof HTMLIFrameElement &&
      created.matches(":popover-open")
    ) {
      created.hidePopover();
    }
  });
  panel = created;
  return created;
}

/** ボタンで選ぶ画面を開閉する。JS が無ければ選べないので、`hidden` で置いたものをここで出す。 */
export function bindThemeButton(button: HTMLButtonElement): void {
  button.popoverTargetElement = themePanel();
  button.setAttribute("aria-haspopup", "dialog");
  button.hidden = false;
}

/** いまのテーマの名前を出すボタン。エディタの設定パネルに置く。 */
export function createThemeButton(): HTMLButtonElement {
  const button = element("button", "button button-dense");
  button.type = "button";
  const render = (): void => {
    button.textContent = themeLabel(currentTheme().id, locale);
  };
  render();
  window.addEventListener(THEME_CHANGE_EVENT, render);
  bindThemeButton(button);
  return button;
}
