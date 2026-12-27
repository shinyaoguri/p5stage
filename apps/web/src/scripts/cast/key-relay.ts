/**
 * Cast のキー以外を作品へ渡す (#873 の決定)。作品にはフォーカスを渡さず、Cast の画面と出力窓が
 * 受けたキーを送る。どのキーを渡すかは `shortcut.ts`。
 */

import type { SketchKey } from "@p5stage/shared";

import { isSketchKey } from "./shortcut";

export class KeyRelay {
  readonly #send: (phase: "down" | "up", key: SketchKey) => void;
  /** 作品が押されていると思っているキー。`code` ごと。 */
  readonly #held = new Map<string, SketchKey>();

  constructor(send: (phase: "down" | "up", key: SketchKey) => void) {
    this.#send = send;
  }

  down(event: KeyboardEvent): void {
    if (!isSketchKey(event)) return;
    const { key, code, keyCode, shiftKey, repeat } = event;
    // 押し始めを渡していないキーの、押しっぱなしの分だけを渡さない。
    if (repeat && !this.#held.has(code)) return;
    const input = { key, code, keyCode, shiftKey, repeat };
    this.#held.set(code, { ...input, repeat: false });
    this.#send("down", input);
  }

  up(event: KeyboardEvent): void {
    const held = this.#held.get(event.code);
    if (held === undefined) return;
    this.#held.delete(event.code);
    this.#send("up", { ...held, shiftKey: event.shiftKey });
  }

  /** 窓を離れると離したことが届かない。押したままにしない。 */
  release(): void {
    for (const key of this.#held.values()) this.#send("up", key);
    this.#held.clear();
  }
}
