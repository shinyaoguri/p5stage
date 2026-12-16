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

import * as lucide from "lucide-static";

import "../../styles/toolbar-button.css";

/** Astro の set:html とブラウザの両方で、絵は読み上げから外す。 */
function decorative(svg: string): string {
  return svg.trim().replace("<svg", '<svg aria-hidden="true"');
}

/**
 * 操作名から絵を引く (ADR 0149)。使う絵だけをビルドに残すため、Lucide の名前は
 * 静的に参照する。色は currentColor、表示寸法は各部品の CSS が決める。
 */
export const ICONS = {
  cloudCheck: decorative(lucide.CloudCheck),
  cloudUpload: decorative(lucide.CloudUpload),
  panelOpen: decorative(lucide.PanelRightOpen),
  panelClose: decorative(lucide.PanelRightClose),
  save: decorative(lucide.Save),
  folder: decorative(lucide.Folder),
  newSketch: decorative(lucide.FilePlus),
  import: decorative(lucide.Upload),
  visibility: decorative(lucide.Eye),
  settings: decorative(lucide.Settings),
  fullscreen: decorative(lucide.Maximize),
  exitFullscreen: decorative(lucide.Minimize),
  // GitHub のマークは公式の形を保つ。
  github:
    decorative(`<svg viewBox="0 0 16 16" fill="currentColor" stroke="none">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
  </svg>`),
  // 実行・停止は 12px でも潰れないよう塗りで描く。
  play: decorative(`<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <polygon points="6,3 20,12 6,21"/>
  </svg>`),
  stop: decorative(`<svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <rect x="5" y="5" width="14" height="14" rx="2"/>
  </svg>`),
  logout: decorative(lucide.LogOut),
  person: decorative(lucide.User),
  externalLink: decorative(lucide.ExternalLink),
  alert: decorative(lucide.TriangleAlert),
  image: decorative(lucide.Image),
  code: decorative(lucide.Code),
  pointer: decorative(lucide.MousePointer),
  // 狭い画面で上下に積むときも左右の形で通す (ADR 0032)。
  split: decorative(lucide.Columns2),
  tag: decorative(lucide.Tag),
  info: decorative(lucide.Info),
  history: decorative(lucide.History),
  share: decorative(lucide.Share2),
  lock: decorative(lucide.Lock),
  fork: decorative(lucide.GitFork),
  link: decorative(lucide.Link),
  broadcast: decorative(lucide.Radio),
  camera: decorative(lucide.Camera),
  cameraOff: decorative(lucide.CameraOff),
  reaction: decorative(lucide.Smile),
  trash: decorative(lucide.Trash2),
  heart: decorative(lucide.Heart),
  // スタジオは授業に限らないので、作品を並べる升目で示す。
  studio: decorative(lucide.LayoutGrid),
  view: decorative(lucide.PanelsTopLeft),
  // 「端末に従う」は明暗を半分ずつ塗り分ける (ADR 0070)。
  schemeSystem:
    decorative(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>
  </svg>`),
  schemeLight: decorative(lucide.Sun),
  schemeDark: decorative(lucide.Moon),
} as const;

export type IconName = keyof typeof ICONS;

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
