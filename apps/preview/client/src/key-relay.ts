/**
 * cast の画面から届いたキーを、表示中のスケッチへイベントとして届ける (#873 の決定 / ADR 0081 の追記)。
 *
 * 上演ではスケッチにフォーカスを渡さないので、キーはスケッチに直には届かない。マウスの位置と同じく
 * (`pointer-relay.ts`)、スケッチの文書の中のイベントに組み立てる。p5 は本物の入力と同じ経路で受ける。
 */

import type { SketchKey } from "@p5stage/shared";

/** スケッチ側の realm のコンストラクタ。 */
interface SketchRealm {
  readonly KeyboardEvent: typeof KeyboardEvent;
}

export function relayKey(
  frame: HTMLIFrameElement | null,
  phase: "down" | "up",
  input: SketchKey
): void {
  const doc = frame?.contentDocument ?? null;
  const view = frame?.contentWindow ?? null;
  if (doc === null || view === null) return;
  const { KeyboardEvent } = view as unknown as SketchRealm;
  const target = doc.activeElement ?? doc.body ?? doc.documentElement;

  /** 作品が既定の動作を止めたら false。 */
  const send = (type: string, code: number): boolean => {
    const event = new KeyboardEvent(type, {
      key: input.key,
      code: input.code,
      shiftKey: input.shiftKey,
      repeat: input.repeat,
      bubbles: true,
      cancelable: true,
      composed: true,
      view: view as Window,
    });
    // 組み立てたイベントでは 0 になる。p5 1.x の `keyCode` と `keyIsDown()` はこの値を読む。
    for (const name of ["keyCode", "which"])
      Object.defineProperty(event, name, { value: code });
    return target.dispatchEvent(event);
  };

  if (phase === "up") {
    send("keyup", input.keyCode);
    return;
  }
  // 文字の入るキーは、本物と同じく `keypress` も続ける (p5 1.x の `keyTyped()`)。
  const character = input.key === "Enter" ? "\r" : input.key;
  if (send("keydown", input.keyCode) && [...character].length === 1)
    send("keypress", character.codePointAt(0)!);
}
