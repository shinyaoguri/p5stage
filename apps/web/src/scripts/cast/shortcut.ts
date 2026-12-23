/** Cast のキー操作 (#873)。操作画面と出力窓の両方で同じ判定を使う。 */

import type { Point } from "@p5stage/shared";

export type CastShortcut = "blackout" | "close-surface";

type KeyInput = Pick<
  KeyboardEvent,
  "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
> & { readonly target: unknown };

/** 矢印キーを自分で使う欄。 */
const FIELDS = "input, select, textarea";
/** 文字を打てる欄。数値と選択の欄では B を打てないので、合わせている途中でもすぐ黒にできる。 */
const TEXT_FIELDS = 'input:not([type="number"]), textarea';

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

export function castShortcut(event: KeyInput): CastShortcut | null {
  if (isModified(event)) return null;
  if (event.key === "Escape") return "close-surface";
  if (event.key.toLowerCase() === "b" && !isWithin(event.target, TEXT_FIELDS)) {
    return "blackout";
  }
  return null;
}
