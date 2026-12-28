/**
 * 本人の CSS とスクリプトの保存 (#491)。エディタの設定と同じ IndexedDB の、別のキーに置く。
 *
 * タブをいくつも開けるので、設定 (settings-store.ts — #738) と同じく**変えた項目だけ**を最新の値に
 * 重ねて書き、書けたら他のタブへ知らせる。
 */

import type { SettingsChannel } from "../settings/settings-store";
import { createStore, type Store } from "../storage/idb-store";
import { EMPTY_CUSTOM, sanitizeCustom, type EditorCustom } from "./custom";

const CUSTOM_KEY = "custom";
const SAVE_DELAY_MS = 300;
const CHANNEL_NAME = "p5stage:editor-custom";

const defaultStore = createStore<unknown>("settings");

function defaultChannel(): SettingsChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
  }
}

/** 保存した値を読む。読めなければ何も当てずに始める。 */
export async function loadCustom(
  store: Store<unknown> = defaultStore
): Promise<EditorCustom> {
  try {
    return sanitizeCustom(await store.get(CUSTOM_KEY));
  } catch {
    return EMPTY_CUSTOM;
  }
}

export interface CustomSaverOptions {
  /** 差し替えはテスト用。 */
  readonly store?: Store<unknown>;
  readonly channel?: SettingsChannel | null;
  /** 他のタブが書いた。まだ書いていない自分の変更を重ねた値を渡す。 */
  readonly onExternalChange: (custom: EditorCustom) => void;
}

export class CustomSaver {
  readonly #store: Store<unknown>;
  readonly #channel: SettingsChannel | null;
  readonly #onExternalChange: (custom: EditorCustom) => void;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pending: Partial<EditorCustom> = {};
  /** 「読んで重ねて書く」を 1 つずつ順に流す。 */
  #queue: Promise<void> = Promise.resolve();

  constructor(options: CustomSaverOptions) {
    this.#store = options.store ?? defaultStore;
    this.#channel =
      options.channel === undefined ? defaultChannel() : options.channel;
    this.#onExternalChange = options.onExternalChange;
    this.#channel?.addEventListener("message", () => {
      this.#queue = this.#queue.then(() => this.#reload());
    });
  }

  /** 変えた項目の保存を予約する。続けて呼んだ分は 1 回にまとまる。 */
  save(patch: Partial<EditorCustom>): void {
    this.#pending = { ...this.#pending, ...patch };
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS);
  }

  /** 予約を待たずに書く。失敗しても投げず、書けなかった分は次の書き込みに持ち越す。 */
  flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (Object.keys(this.#pending).length > 0)
      this.#queue = this.#queue.then(() => this.#write());
    return this.#queue;
  }

  async #write(): Promise<void> {
    const patch = this.#pending;
    if (Object.keys(patch).length === 0) return;
    this.#pending = {};
    try {
      const stored = sanitizeCustom(await this.#store.get(CUSTOM_KEY));
      await this.#store.put(CUSTOM_KEY, { ...stored, ...patch });
    } catch {
      this.#pending = { ...patch, ...this.#pending };
      return;
    }
    try {
      this.#channel?.postMessage(null);
    } catch {
      // 知らせられなくても、他のタブは次に開いたときに読む。
    }
  }

  async #reload(): Promise<void> {
    let stored: unknown;
    try {
      stored = await this.#store.get(CUSTOM_KEY);
    } catch {
      return;
    }
    this.#onExternalChange({ ...sanitizeCustom(stored), ...this.#pending });
  }
}
