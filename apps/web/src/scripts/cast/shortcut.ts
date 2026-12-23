/** Cast のキー操作 (#873)。操作画面と出力窓の両方で同じ判定を使う。 */

export type CastShortcut = "blackout" | "close-surface";

type KeyInput = Pick<
  KeyboardEvent,
  "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
> & { readonly target: unknown };

/** 文字を打っている欄か。出力窓の要素は別の realm なので `instanceof` で見分けない。 */
function isTyping(target: unknown): boolean {
  const { closest } = (target ?? {}) as Partial<Element>;
  return (
    typeof closest === "function" &&
    closest.call(target, "input, select, textarea") !== null
  );
}

export function castShortcut(event: KeyInput): CastShortcut | null {
  if (event.isComposing) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  if (event.key === "Escape") return "close-surface";
  if (event.key.toLowerCase() === "b" && !isTyping(event.target)) {
    return "blackout";
  }
  return null;
}
