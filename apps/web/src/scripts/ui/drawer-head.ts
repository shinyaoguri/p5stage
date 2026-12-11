/**
 * 右から被せるドロワーの見出しの行 (#506)。題と閉じるボタンを並べる。
 *
 * 見た目は styles/drawer.css の `.drawer-head` / `.drawer-title` / `.drawer-close`。
 * 作品のドロワー (components/SketchDrawer.astro・SketchEditDrawer.astro) は同じ形をマークアップで書くので、
 * 閉じるボタンの × の形 (`DRAWER_CLOSE_ICON`) はここから両方が引く。
 */

/** 閉じるボタンの ×。線は角を立てる (ADR 0064)。読み上げは aria-label が持つ。 */
export const DRAWER_CLOSE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>`;

export interface DrawerHeadOptions {
  /** 見出し (h2) の文言。 */
  title: string;
  /** 閉じるボタンの名前 (aria-label と title)。 */
  closeLabel: string;
  onClose: () => void;
  /**
   * 各ドロワーが自分の名前で引けるように足すクラス (`<name>-header` / `-title` / `-close`)。
   * 見た目は持たせない (共通の `.drawer-*` が持つ)。
   */
  name: string;
}

export function createDrawerHead(options: DrawerHeadOptions): HTMLElement {
  const header = document.createElement("div");
  header.className = `drawer-head ${options.name}-header`;

  const title = document.createElement("h2");
  title.className = `drawer-title ${options.name}-title`;
  title.textContent = options.title;

  const close = document.createElement("button");
  close.type = "button";
  close.className = `drawer-close ${options.name}-close`;
  close.innerHTML = DRAWER_CLOSE_ICON;
  close.title = options.closeLabel;
  close.setAttribute("aria-label", options.closeLabel);
  close.addEventListener("click", options.onClose);

  header.replaceChildren(title, close);
  return header;
}
