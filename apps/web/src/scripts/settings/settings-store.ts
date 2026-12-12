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
 *
 * エディタは複数のタブで開かれうる (#738)。タブのメモリの値を丸ごと書くと、
 * 別のタブで変えた項目を古い値で戻してしまう。そこで書くときは**変えた項目だけ**を
 * IndexedDB の最新の値に重ね、書けたら BroadcastChannel で他のタブへ知らせる。
 * 知らせを受けたタブは読み直して画面へ写す。逃がす分も、変えた項目だけにする。
 */

import { createStore, type Store } from "../storage/idb-store";
import type { EditorSettings, SettingKey } from "./definitions";
import { DEFAULT_SETTINGS, sanitizeSettings } from "./settings";

const SETTINGS_KEY = "editor";
const SAVE_DELAY_MS = 300;

/** 他のタブへ書いたことを知らせる通り道の名前 (BroadcastChannel)。 */
const CHANNEL_NAME = "p5stage:settings";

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

/**
 * 設定の一部 (変えた項目だけ)。書くときに最新の値へ重ねる。
 *
 * 値の型はキーごとに違うので、重ねた後に `sanitizeSettings` を通して 1 式に戻す。
 */
type SettingsPatch = Partial<Record<SettingKey, unknown>>;

/** 読んだ値を重ねられる形にする。オブジェクトでなければ何も持たない。 */
function asPatch(value: unknown): SettingsPatch {
  return typeof value === "object" && value !== null
    ? (value as SettingsPatch)
    : {};
}

/** 2 つの設定で値が違う項目。値はどれも数値・真偽・文字列なので浅く比べる。 */
function changedKeys(
  before: EditorSettings,
  after: EditorSettings
): SettingKey[] {
  return (Object.keys(after) as SettingKey[]).filter(
    (key) => !Object.is(before[key], after[key])
  );
}

/**
 * 他のタブへ書いたことを知らせる通り道。BroadcastChannel の必要な面だけ。
 *
 * 知らせは「書いた」だけで中身を運ばない。受けた側は IndexedDB を読み直す
 * (知らせが前後しても、読むのはいつも最新の値になる)。差し替えはテスト用。
 */
export interface SettingsChannel {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: () => void): void;
}

function defaultChannel(): SettingsChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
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
 * 前回の離脱間際に逃がした分があれば、IndexedDB より新しいのでそれを重ねる。
 * 逃がすのは着地していなかった項目だけなので、その間に別のタブが変えた
 * 項目は IndexedDB の値が残る (#738)。IndexedDB へ書き戻せたら逃がした分は
 * 消す。書き戻せなければ残しておき、次の起動でまた採る。
 */
export async function loadSettings(
  options: SettingsStorage = {}
): Promise<EditorSettings> {
  const store = options.store ?? defaultStore;
  const rescue =
    options.rescue === undefined ? defaultRescue() : options.rescue;

  const rescued = readRescued(rescue);
  let stored: unknown;
  try {
    stored = await store.get(SETTINGS_KEY);
  } catch {
    if (rescued === undefined) return DEFAULT_SETTINGS;
  }
  if (rescued === undefined) return sanitizeSettings(stored);

  const settings = sanitizeSettings({
    ...asPatch(stored),
    ...asPatch(rescued),
  });
  try {
    await store.put(SETTINGS_KEY, settings);
    removeRescued(rescue);
  } catch {
    // 書き戻せなくても、この起動では逃がした値で始められる。
  }
  return settings;
}

export interface SettingsSaverOptions extends SettingsStorage {
  /**
   * 起動時に読んだ設定 (画面に出ている値)。`save()` はこれとの差を変えた項目と
   * みなす。省くと既定の設定。
   */
  initial?: EditorSettings;
  /** 他のタブとの通り道 (差し替えはテスト用)。null なら知らせも受けもしない。 */
  channel?: SettingsChannel | null;
  /**
   * 他のタブが設定を書いた。渡すのは IndexedDB の最新の値に、このタブが
   * まだ書いていない変更を重ねたもの。画面に出ている値と同じなら呼ばない。
   *
   * ここで受けた値を `save()` に渡しても書き直さない (変えた項目が無いため)。
   */
  onExternalChange?: (settings: EditorSettings) => void;
}

export class SettingsSaver {
  readonly #store: Store<unknown>;
  readonly #rescue: RescueStorage | null;
  readonly #channel: SettingsChannel | null;
  readonly #onExternalChange: ((settings: EditorSettings) => void) | null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  /** 画面に出ている設定。`save()` で変えた項目は、これと比べて決める。 */
  #current: EditorSettings;
  /** 変えたが、まだ書き始めていない項目。 */
  #pending: SettingsPatch = {};

  /**
   * 書き込みと読み直しの順番待ち。
   *
   * 書き込みは「読んで重ねて書く」なので、同じタブの 2 つが並んで走ると
   * 後の方が先の方の項目を読まずに書いてしまう。1 つずつ順に流す。
   */
  #queue: Promise<void> = Promise.resolve();

  /**
   * 着地を数える通し番号。項目を変える `save()` のたびに 1 進む。
   *
   * 「どこまで着地したか」(`#landed`) と「どこまで逃がしたか」(`#rescued`) を
   * 番号で比べる。値そのものではなく番号で見るのは、古い書き込みが後から
   * 着地したときに、より新しい値を逃がした分まで消さないため。
   */
  #seq = 0;
  #landed = 0;
  #rescued = 0;
  /** まだ着地していない項目と、それを最後に変えたときの番号。`rescue()` が逃がす分。 */
  readonly #unlanded = new Map<SettingKey, number>();

  constructor(options: SettingsSaverOptions = {}) {
    this.#store = options.store ?? defaultStore;
    this.#rescue =
      options.rescue === undefined ? defaultRescue() : options.rescue;
    this.#channel =
      options.channel === undefined ? defaultChannel() : options.channel;
    this.#onExternalChange = options.onExternalChange ?? null;
    this.#current = options.initial ?? DEFAULT_SETTINGS;
    // 写す先が無ければ読み直さない。`#current` は画面に出ている値なので、
    // 画面が変わらないのにここだけ進めると、次の `save()` の差が狂う。
    if (this.#onExternalChange !== null) {
      this.#channel?.addEventListener("message", () => {
        this.#queue = this.#queue.then(() => this.#reload());
      });
    }
  }

  /**
   * 保存を予約する。連続して呼ばれた分は 1 回の書き込みにまとまる。
   * 書くのは、画面に出ていた値から変えた項目だけ。
   */
  save(settings: EditorSettings): void {
    const changed = changedKeys(this.#current, settings);
    this.#current = settings;
    if (changed.length === 0) return;

    this.#seq += 1;
    for (const key of changed) {
      this.#pending[key] = settings[key];
      this.#unlanded.set(key, this.#seq);
    }
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, SAVE_DELAY_MS);
  }

  /**
   * 予約を待たずに書く。失敗しても投げない (保存できないことは分岐の一つ)。
   * 返す Promise は、先に始まっていた書き込みも含めて終わるまで待つ。
   */
  flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (Object.keys(this.#pending).length > 0) {
      const patch = this.#pending;
      const seq = this.#seq;
      this.#pending = {};
      this.#queue = this.#queue.then(() => this.#write(patch, seq));
    }
    return this.#queue;
  }

  async #write(patch: SettingsPatch, seq: number): Promise<void> {
    try {
      const stored = await this.#store.get(SETTINGS_KEY);
      await this.#store.put(
        SETTINGS_KEY,
        sanitizeSettings({ ...asPatch(stored), ...patch })
      );
    } catch {
      // 保存できない環境でも編集は続けられる。書けなかった項目は捨てず、
      // 次の書き込みに持ち越す (その後に変えた値の方を採る)。
      this.#pending = { ...patch, ...this.#pending };
      return;
    }
    this.#landed = Math.max(this.#landed, seq);
    for (const [key, changedAt] of this.#unlanded) {
      if (changedAt <= seq) this.#unlanded.delete(key);
    }
    // 逃がした分まで IndexedDB に着地したら、逃がし先は要らない。残しておくと、
    // ページが生き残ってその後に変えた設定より古い値を次の起動で採ってしまう。
    if (this.#rescued !== 0 && this.#landed >= this.#rescued) {
      this.#rescued = 0;
      removeRescued(this.#rescue);
    }
    try {
      this.#channel?.postMessage(null);
    } catch {
      // 知らせられなくても、他のタブは次に書くときに最新の値へ重ねるので失わない。
    }
  }

  /**
   * 他のタブが書いた。読み直し、まだ着地していない自分の変更を重ねて画面へ写す。
   *
   * 重ねるのは書き始めていない分だけでは足りない。書き始めたが着地していない分
   * (順番待ちでこの読み直しより後ろにいる書き込み) を落とすと、自分で変えた
   * 項目が画面の上で一瞬戻る。
   */
  async #reload(): Promise<void> {
    let stored: unknown;
    try {
      stored = await this.#store.get(SETTINGS_KEY);
    } catch {
      return;
    }
    const next = sanitizeSettings({
      ...asPatch(stored),
      ...this.#unlandedPatch(),
    });
    if (changedKeys(this.#current, next).length === 0) return;
    this.#current = next;
    try {
      this.#onExternalChange?.(next);
    } catch (error) {
      // 順番待ちを reject させると、以降の書き込みがすべて飛ばされる。
      // 失敗は握りつぶさず、順番待ちの外で投げ直して見えるようにする。
      setTimeout(() => {
        throw error;
      });
    }
  }

  /** まだ着地していない項目の、画面に出ている値。 */
  #unlandedPatch(): SettingsPatch {
    const patch: SettingsPatch = {};
    for (const key of this.#unlanded.keys()) patch[key] = this.#current[key];
    return patch;
  }

  /**
   * まだ着地していない項目を、同期で書ける置き場へ逃がす。
   *
   * ページを離れる間際 (`pagehide` など) に `flush()` と並べて呼ぶ。
   * `flush()` が始めた非同期の書き込みは、ページの破棄が先に来ると着地しない。
   * すべて着地済みなら何もしない (普段の保存先は IndexedDB のまま)。
   * 逃がすのは変えた項目だけで、次の起動で IndexedDB の値に重ねる。
   */
  rescue(): void {
    if (this.#unlanded.size === 0) return;
    if (this.#rescued >= this.#seq) return;
    try {
      this.#rescue?.setItem(RESCUE_KEY, JSON.stringify(this.#unlandedPatch()));
      this.#rescued = this.#seq;
    } catch {
      // 逃がせなければ、IndexedDB の書き込みが間に合うことに賭けるだけ。
    }
  }
}
