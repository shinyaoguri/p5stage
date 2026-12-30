/** PR のデモの場所の割り当て (#1607 / ADR 1607)。配る側と、入口の Worker が同じものを使う。 */

/** 同時に置けるデモの数。 */
export const DEMO_SLOTS = 10;

/** PR の置き場所。番号だけで決まるので、割り当てをどこにも記録しない。 */
export function demoSlot(pr: number): number {
  return pr % DEMO_SLOTS;
}

export function demoWorkerName(slot: number): string {
  return `p5stage-demo-${slot}`;
}

/** 場所に今どの PR が入っているかを、デモの Worker が応答に付ける。 */
export const DEMO_HEADER = "X-P5stage-Demo";
