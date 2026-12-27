/** Cast のキー操作 (#873)。操作画面と出力窓の両方で同じ判定を使う。 */

import type { Point } from "@p5stage/shared";

export type CastShortcut =
  "blackout" | "close-surface" | "previous" | "play" | "next";

type KeyInput = Pick<
  KeyboardEvent,
  "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
> & { readonly target: unknown };

/** 矢印キーを自分で使う欄。 */
const FIELDS = "input, select, textarea";
/** 文字を打てる欄。ほかの欄では B を打てないので、合わせている途中でもすぐ黒にできる。 */
const TEXT_FIELDS =
  'input:not([type="number"], [type="checkbox"], [type="range"]), textarea';

/** 押すと動く部品。Enter と Space は部品の操作に使う。 */
const PRESSABLE = "button, a, summary";

/** 出力窓の要素は別の realm なので `instanceof` で見分けない。 */
function isWithin(target: unknown, selector: string): boolean {
  const { closest } = (target ?? {}) as Partial<Element>;
  return (
    typeof closest === "function" && closest.call(target, selector) !== null
  );
}

function isModified(event: KeyInput): boolean {
  return (
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  );
}

const NUDGES: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/** マッピングを開いている間の矢印キー: 選んでいる点を動かす量 (画素)。 */
export function mappingNudge(event: KeyInput): Point | null {
  if (isModified(event) || isWithin(event.target, FIELDS)) return null;
  return NUDGES[event.key] ?? null;
}

/** マッピングを開いている間の、元に戻す・やり直す。欄の中では、欄の文字を戻すほうに譲る。 */
export function mappingHistory(event: KeyInput): "undo" | "redo" | null {
  const { altKey, ctrlKey, metaKey, shiftKey, isComposing, target } = event;
  if (isComposing || altKey || ctrlKey === metaKey || isWithin(target, FIELDS))
    return null;
  const key = event.key.toLowerCase();
  if (key === "z") return shiftKey ? "redo" : "undo";
  return key === "y" && ctrlKey && !shiftKey ? "redo" : null;
}

/** Cast が使うキー (#873)。押し方によらず、作品には渡さない。 */
const CAST_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(NUDGES),
  " ",
  "b",
  "Escape",
]);
/** 作品へ渡すキーか。Cast の操作・画面の移動・文字の入力・ブラウザのショートカットには使わせない。 */
export function isSketchKey(event: KeyInput): boolean {
  const { key, target } = event;
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey)
    return false;
  if (
    key === "Tab" ||
    CAST_KEYS.has(key.length === 1 ? key.toLowerCase() : key)
  )
    return false;
  return (
    !isWithin(target, FIELDS) &&
    !(key === "Enter" && isWithin(target, PRESSABLE))
  );
}

export function castShortcut(event: KeyInput): CastShortcut | null {
  if (isModified(event)) return null;
  if (event.key === "Escape") return "close-surface";
  if (event.key.toLowerCase() === "b" && !isWithin(event.target, TEXT_FIELDS)) {
    return "blackout";
  }
  if (isWithin(event.target, FIELDS)) return null;
  if (event.key === "ArrowLeft") return "previous";
  if (event.key === "ArrowRight") return "next";
  // ボタンの上の Space は、そのボタンを押す操作。
  return event.key === " " && !isWithin(event.target, PRESSABLE)
    ? "play"
    : null;
}
