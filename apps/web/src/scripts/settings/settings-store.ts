/**
 * 設定の永続化。
 *
 * 保存先は IndexedDB (storage/idb-store.ts)。ドラフト自動保存 (1-6) と同じ層に
 * 載せてあり、保存先が 2 つに割れないようにしている。
 *
 * スライダーは 1 回の操作で何十回も値が変わるので、書き込みは間引く。
 * 取りこぼしを防ぐため、ページを離れるときは `flush()` で即座に書く。
 *
 * ただし IndexedDB の書き込みは非同期で、ページの破棄が先に来ると着地しない
 * (#26: 値を変えてすぐリロードすると戻る)。そこで離脱間際には `rescue()` で、
 * **まだ着地していない分だけ**を localStorage へ同期で逃がす。次の起動で
 * `loadSettings()` がそれを採り、IndexedDB へ書き戻してから消す。保存先が 2 つに
 * 割れるのは、この引き継ぎの間だけ。
 */

import { createStore, type Store } from "../storage/idb-store";
import type { EditorSettings } from "./definitions";
import { DEFAULT_SETTINGS, sanitizeSettings } from "./settings";

const SETTINGS_KEY = "editor";
const SAVE_DELAY_MS = 300;

/** 離脱間際に逃がした設定の置き場 (localStorage のキー)。 */
export const RESCUE_KEY = "p5stage:settings-rescue";

const defaultStore = createStore<unknown>("settings");

/**
 * 同期で書ける置き場。localStorage の必要な面だけ。
 *
 * 差し替えはテスト用。localStorage そのものは無効化されていると、触った時点で
 * 例外を投げることがある (Safari のプライベートブラウジングなど)。
 */
export type RescueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultRescue(): RescueStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 逃がした設定を読む。無いか読めなければ undefined。 */
function readRescued(rescue: RescueStorage | null): unknown {
  if (rescue === null) return undefined;
  try {
    const raw = rescue.getItem(RESCUE_KEY);
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    // 壊れた値は持ち越さない。消せなければ次回も同じ分岐に来るだけ。
    removeRescued(rescue);
    return undefined;
  }
}

function removeRescued(rescue: RescueStorage | null): void {
  try {
    rescue?.removeItem(RESCUE_KEY);
  } catch {
    // 消せなくても、次の起動で同じ値を採り直すだけで害は無い。
  }
}

export interface SettingsStorage {
  /** 保存先 (差し替えはテスト用)。 */
  store?: Store<unknown>;
  /** 離脱間際の逃がし先 (差し替えはテスト用)。null なら逃がさない。 */
  rescue?: RescueStorage | null;
}

/**
 * 保存済みの設定を読む。
 *
 * 読めない環境 (IndexedDB が無効・容量超過) でも既定で始められるようにする。
 * 設定はあくまで見た目の調整で、読めないことがエディタを開けない理由にはならない。
 *
 * 前回の離脱間際に逃がした分があれば、IndexedDB より新しいのでそちらを採る。
 * IndexedDB へ書き戻せたら逃がした分は消す。書き戻せなければ残しておき、
 * 次の起動でまた採る。
 */
export async function loadSettings(
  options: SettingsStorage = {}
): Promise<EditorSettings> {
  const store = options.store ?? defaultStore;
  const rescue =
    options.rescue === undefined ? defaultRescue() : options.rescue;

  const rescued = readRescued(rescue);
  if (rescued !== undefined) {
    const settings = sanitizeSettings(rescued);
    try {
      await store.put(SETTINGS_KEY, settings);
      removeRescued(rescue);
    } catch {
      // 書き戻せなくても、この起動では逃がした値で始められる。
    }
    return settings;
  }

  try {
    return sanitizeSettings(await store.get(SETTINGS_KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export class SettingsSaver {
  readonly #store: Store<unknown>;
  readonly #rescue: RescueStorage | null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pending: EditorSettings | null = null;

  /**
   * 着地を数える通し番号。`save()` のたびに 1 進む。
   *
   * 「どこまで着地したか」(`#landed`) と「どこまで逃がしたか」(`#rescued`) を
   * 番号で比べる。値そのものではなく番号で見るのは、古い書き込みが後から
   * 着地したときに、より新しい値を逃がした分まで消さないため。
   */
  #seq = 0;
  #landed = 0;
  #rescued = 0;
  /** 最後に `save()` された値。着地していなければ `rescue()` で逃がす。 */
  #latest: EditorSettings | null = null;

  constructor(options: SettingsStorage = {}) {
    this.#store = options.store ?? defaultStore;
    this.#rescue =
      options.rescue === undefined ? defaultRescue() : options.rescue;
  }

  /** 保存を予約する。連続して呼ばれた分は最後の 1 つにまとまる。 */
  save(settings: EditorSettings): void {
    this.#seq += 1;
    this.#latest = settings;
    this.#pending = settings;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, SAVE_DELAY_MS);
  }

  /** 予約を待たずに書く。失敗しても投げない (保存できないことは分岐の一つ)。 */
  async flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const settings = this.#pending;
    if (settings === null) return;
    this.#pending = null;
    const seq = this.#seq;
    try {
      await this.#store.put(SETTINGS_KEY, settings);
    } catch {
      // 保存できない環境でも編集は続けられる。次の変更でまた試みる。
      return;
    }
    this.#landed = Math.max(this.#landed, seq);
    // 逃がした分まで IndexedDB に着地したら、逃がし先は要らない。残しておくと、
    // ページが生き残ってその後に変えた設定より古い値を次の起動で採ってしまう。
    if (this.#rescued !== 0 && this.#landed >= this.#rescued) {
      this.#rescued = 0;
      removeRescued(this.#rescue);
    }
  }

  /**
   * まだ着地していない設定を、同期で書ける置き場へ逃がす。
   *
   * ページを離れる間際 (`pagehide` など) に `flush()` と並べて呼ぶ。
   * `flush()` が始めた非同期の書き込みは、ページの破棄が先に来ると着地しない。
   * すべて着地済みなら何もしない (普段の保存先は IndexedDB のまま)。
   */
  rescue(): void {
    if (this.#latest === null || this.#landed >= this.#seq) return;
    if (this.#rescued >= this.#seq) return;
    try {
      this.#rescue?.setItem(RESCUE_KEY, JSON.stringify(this.#latest));
      this.#rescued = this.#seq;
    } catch {
      // 逃がせなければ、IndexedDB の書き込みが間に合うことに賭けるだけ。
    }
  }
}
