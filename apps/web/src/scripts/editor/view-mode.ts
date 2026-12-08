/**
 * エディタの表示モード (#312)。
 *
 * 重ね・編集 / 重ね・操作 (ADR 0031) / 分割 (ADR 0032) の 3 つ。正本は設定の
 * `layout` と操作モードの 2 つで、表示モードはそこから導く (edit.astro)。
 */

export type ViewMode = "edit" | "interact" | "split";

/** ショートカットの表記。mac は ⌘、それ以外は Ctrl。 */
export function viewModeShortcuts(): { interact: string; split: string } {
  const mac = navigator.userAgent.includes("Macintosh");
  return mac
    ? { interact: "⌘\\", split: "⌘⇧\\" }
    : { interact: "Ctrl+\\", split: "Ctrl+Shift+\\" };
}
