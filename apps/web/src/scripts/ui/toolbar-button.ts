/**
 * 右上の操作列に並べるアイコンボタン (#41 の 2)。
 *
 * 移植元は canvastage の `ICONS` / `makeToolbarButton()` (`src/main.ts`)。
 * スケッチの上に重なる UI なので、操作系は枠付きのテキストではなく**薄いアイコン**に
 * して、下のスケッチをできるだけ隠さない。
 *
 * **アイコンだけのボタンは名前を持たない。** 支援技術には「ボタン」としか読まれず、
 * マウスでも何のボタンか分からない。`title` (ホバー) と `aria-label` (支援技術) の
 * 両方を必ず与え、SVG 自体は `aria-hidden` で読み上げから外す。ここを組み立てで
 * 強制するために、素の `<button>` を各パネルが作るのをやめてこの関数へ寄せる。
 */

import "../../styles/toolbar-button.css";
import { ICONS, type IconName } from "../../lib/ui/icons";

export { ICONS, type IconName };

export interface ToolbarButtonOptions {
  /**
   * 何のボタンか。`title` と `aria-label` の両方になる。**省略できない**。
   *
   * ここに入れるのは**押すと何が起きるか**だけ。「今どうなっているか」は入れない —
   * 状態はアイコン自身が色とドットで示し (#41 の 6)、読み上げには
   * `aria-describedby` で別に渡す。名前に混ぜると `保存 (保存しました (8/14 18:03))`
   * のような入れ子になり、ホバーするたび読まされる。
   */
  readonly label: string;
  readonly icon: IconName;
  readonly id?: string;
  readonly onClick?: () => void;
  /**
   * 広い幅 (1000px 以上) でアイコンに添える短い文字 (ADR 0110 決定 5)。狭い幅では出ない。
   * 名前 (`label`) の頭と同じ語にする — 見えている文字が名前に含まれていないと、声で
   * 操作する人が見えている語で呼べない。
   */
  readonly text?: string;
}

/** 操作列のアイコンボタンを作る。 */
export function makeToolbarButton(
  options: ToolbarButtonOptions
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolbar-btn";
  if (options.id !== undefined) button.id = options.id;
  setToolbarButtonIcon(button, options.icon);
  setToolbarButtonLabel(button, options.label);
  if (options.text !== undefined) addToolbarButtonText(button, options.text);
  if (options.onClick !== undefined) {
    button.addEventListener("click", options.onClick);
  }
  return button;
}

/**
 * 広い幅でだけ見せる文字をボタンに添える (ADR 0110 決定 5)。出し入れは
 * styles/toolbar-button.css の `.toolbar-btn-text`。名前は `aria-label` が持つので、
 * 文字は読み上げから外す。
 */
export function addToolbarButtonText(
  button: ToolbarElement,
  text: string
): void {
  const span = document.createElement("span");
  span.className = "toolbar-btn-text";
  span.setAttribute("aria-hidden", "true");
  span.textContent = text;
  button.appendChild(span);
}

export interface ToolbarLinkOptions {
  /** どこへ行くか。`title` と `aria-label` の両方になる。**省略できない**。 */
  readonly label: string;
  readonly icon: IconName;
  readonly id?: string;
}

/**
 * 操作列のアイコンリンクを作る。
 *
 * 行き先 (作品ページ・Gist) は**文字で名乗らせない**。操作列は他がすべてアイコン
 * なので、そこだけ文字が並ぶと列が途切れて見える。押す先が外部のページであることは
 * アイコンで示し、名前はホバーと読み上げが持つ。
 *
 * ボタンと同じ見た目 (`.toolbar-btn`) に乗せるが、**リンクはリンクのまま**にする —
 * 別のタブで開く・URL をコピーするといった、リンクにしかできない操作が要る。
 */
export function makeToolbarLink(
  options: ToolbarLinkOptions
): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = "toolbar-btn";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (options.id !== undefined) link.id = options.id;
  setToolbarButtonIcon(link, options.icon);
  setToolbarButtonLabel(link, options.label);
  return link;
}

/** 操作列に並ぶもの (アイコンボタンとアイコンリンク)。 */
type ToolbarElement = HTMLButtonElement | HTMLAnchorElement;

/**
 * ボタンの名前を差し替える。
 *
 * `title` と `aria-label` は必ず一緒に動かす。片方だけ変えると、見えている説明と
 * 読み上げが食い違う。
 */
export function setToolbarButtonLabel(
  button: ToolbarElement,
  label: string
): void {
  button.title = label;
  button.setAttribute("aria-label", label);
}

/**
 * ボタンのアイコンを差し替える。名前は `aria-label` が持つので SVG は読み上げから
 * 外す。
 *
 * 差し替えるのはアイコンの槽 (SVG か、アカウントのアバターの画像) だけで、ボタンが持つ
 * ほかの子 (広い幅の文字・鍵の印) は残す。
 */
export function setToolbarButtonIcon(
  button: ToolbarElement,
  icon: IconName
): void {
  const template = document.createElement("template");
  template.innerHTML = ICONS[icon];
  const svg = template.content.firstElementChild;
  if (svg === null) return;
  const current = button.querySelector(":scope > :is(svg, img)");
  if (current === null) button.insertBefore(svg, button.firstChild);
  else button.replaceChild(svg, current);
}
