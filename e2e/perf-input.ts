import type { Keyboard } from "@playwright/test";

/** 入力・候補の監視・計測結果で同じ条件を使う (#1038)。 */
export const COMPLETION_INPUT = {
  prefix: "createCan",
  expected: "createCanvas",
  delayMs: 100,
} as const;

export function typeCompletionPrefix(
  keyboard: Pick<Keyboard, "type">
): Promise<void> {
  return keyboard.type(COMPLETION_INPUT.prefix, {
    delay: COMPLETION_INPUT.delayMs,
  });
}
