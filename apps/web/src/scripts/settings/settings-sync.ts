/**
 * エディタの設定を、アカウントを通して端末の間で揃える (#1571 / ADR 1571)。
 *
 * 画面に出ている値の正本は、これまでどおり端末の IndexedDB (settings-store.ts)。ここは、変えた項目を
 * アカウントへ送り、エディタを開いたときにアカウントの値を端末へ写すだけ。届かなくても、ログインして
 * いなくても、エディタは端末の値で動く。
 *
 * アカウントが持つのは既定から変えた項目だけなので、そこに無い項目は「既定」を意味する。
 *
 * 送れていない項目の名前は localStorage に残す。次に開いたとき、アカウントの古い値で上書きせず、
 * こちらから送り直すため。同期で書くので、変えてすぐページを閉じても残る。
 */

import { saveRequest } from "../autosave/save-request";
import type { EditorSettings, SettingKey } from "./definitions";
import { DEFAULT_SETTINGS, sanitizeSettings, SYNCED_KEYS } from "./settings";
import { readSettingsFile } from "./settings-file";
import type { RescueStorage } from "./settings-store";

const ENDPOINT = "/api/users/me/editor-settings";
const SEND_DELAY_MS = 1000;

/**
 * `editor.json` をこの設定とつないだ backstage の作品 ID を、設定と一緒に残す名前 (#1585)。
 * 画面の設定の項目ではない。
 */
const LINKED_KEY = "backstage";

/** 送れていない項目の置き場 (localStorage のキー)。 */
export const UNSENT_KEY = "p5stage:settings-unsent";

export interface SettingsAnswer {
  readonly userId: number;
  /** 既定から変えた項目。まだ一度も揃えていなければ null。 */
  readonly settings: Readonly<Record<string, unknown>> | null;
}

export type SettingsPatch = Partial<
  Record<SettingKey | typeof LINKED_KEY, unknown>
>;

export interface SettingsSyncOptions {
  /** 起動時の設定 (画面に出ている値)。 */
  readonly initial: EditorSettings;
  /** アカウントの値を受けた。画面と端末の保存先へ写す。 */
  readonly onApply: (settings: EditorSettings) => void;
  /** 以下の差し替えはテスト用。 */
  readonly load?: () => Promise<SettingsAnswer | null>;
  readonly send?: (patch: SettingsPatch) => Promise<boolean>;
  readonly storage?: RescueStorage | null;
}

/** 最後に揃えた人と、その人へ送れていない項目。 */
interface Unsent {
  readonly userId: number;
  readonly keys: readonly SettingKey[];
}

async function fetchSettings(): Promise<SettingsAnswer | null> {
  const response = await fetch(ENDPOINT);
  // 断られたときも本文を読み切る。残すと、通信が終わらないままになる。
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body as SettingsAnswer | null;
}

const sendSettings = async (patch: SettingsPatch): Promise<boolean> =>
  (await saveRequest(ENDPOINT, "PATCH", patch)).ok;

function localStorageOrNull(): RescueStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export class SettingsSync {
  readonly #onApply: (settings: EditorSettings) => void;
  readonly #load: () => Promise<SettingsAnswer | null>;
  readonly #send: (patch: SettingsPatch) => Promise<boolean>;
  readonly #storage: RescueStorage | null;
  #current: EditorSettings;
  /** このタブで変えて、まだ送れていない項目。 */
  readonly #unsent = new Set<SettingKey>();
  /** 送り先の人。確かめるまでは、前に揃えた人とみなして控えだけ残す。 */
  #userId: number | null;
  #state: "asking" | "on" | "off" = "asking";
  #linked: string | null = null;
  /** つないだが、まだ送れていないか。 */
  #linkUnsent = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #sending = false;

  constructor(options: SettingsSyncOptions) {
    this.#current = options.initial;
    this.#onApply = options.onApply;
    this.#load = options.load ?? fetchSettings;
    this.#send = options.send ?? sendSettings;
    this.#storage =
      options.storage === undefined ? localStorageOrNull() : options.storage;
    this.#userId = this.#read()?.userId ?? null;
  }

  /**
   * つないだ backstage の作品 ID。無ければ null。アカウントの答えを聞けていなければ undefined で、
   * 答えの無いまま決めない。
   */
  get linkedId(): string | null | undefined {
    return this.#state === "asking" ? undefined : this.#linked;
  }

  /** この作品の `editor.json` と、この設定をつないだ。 */
  link(sketchId: string): void {
    if (this.#state !== "on" || this.#linked === sketchId) return;
    this.#linked = sketchId;
    this.#linkUnsent = true;
    this.#schedule();
  }

  /** アカウントの値を受け取り、送れていない分を送る。 */
  async start(): Promise<void> {
    const before = this.#read();
    let answer: SettingsAnswer | null;
    try {
      answer = await this.#load();
    } catch {
      // 届かなければ端末の値で動く。変えた項目は控えてあり、次に開いたときに送る。
      return;
    }
    if (answer === null) {
      // ログインしていない間の変更は、前にここで使った人のものにしない。
      this.#state = "off";
      this.#unsent.clear();
      this.#write(before);
      return;
    }
    const samePerson = before === null || before.userId === answer.userId;
    this.#userId = answer.userId;
    this.#state = "on";
    const linked = answer.settings?.[LINKED_KEY];
    this.#linked = typeof linked === "string" ? linked : null;
    if (samePerson) for (const key of before?.keys ?? []) this.#unsent.add(key);

    if (answer.settings === null && samePerson) {
      // 初めて揃える。いまこの端末で使っている値を、アカウントの最初の値にする。
      for (const key of SYNCED_KEYS)
        if (this.#current[key] !== DEFAULT_SETTINGS[key]) this.#unsent.add(key);
    } else {
      // 別の人が使っていた端末では、まだ何も持たない人にも前の人の値を引き継がない。
      this.#apply(answer.settings ?? {});
    }
    this.#write({ userId: answer.userId, keys: [...this.#unsent] });
    await this.#flushUnsent();
  }

  /** 設定が変わった。変えた項目を控え、少し待ってから送る。 */
  save(settings: EditorSettings): void {
    const changed = SYNCED_KEYS.filter(
      (key) => settings[key] !== this.#current[key]
    );
    this.#current = settings;
    if (changed.length === 0 || this.#state === "off") return;
    for (const key of changed) this.#unsent.add(key);
    this.#remember(changed, []);
    if (this.#state === "on") this.#schedule();
  }

  /** ほかのタブが変えた値を受けた。送るのは変えたタブなので、ここでは送らない。 */
  adopt(settings: EditorSettings): void {
    this.#current = settings;
  }

  /** ページを離れる。待たずに送る。間に合わなくても、次に開いたときに送り直す。 */
  flush(): void {
    if (this.#timer !== null) void this.#flushUnsent();
  }

  #apply(account: Readonly<Record<string, unknown>>): void {
    // 既定を敷いてから重ねる。無い項目を「古い版が書いた」とみなす引き継ぎを働かせない。
    const wanted = sanitizeSettings({ ...DEFAULT_SETTINGS, ...account });
    const next: Record<string, unknown> = { ...this.#current };
    let changed = false;
    for (const key of SYNCED_KEYS) {
      if (this.#unsent.has(key) || next[key] === wanted[key]) continue;
      next[key] = wanted[key];
      changed = true;
    }
    if (!changed) return;
    this.#current = next as EditorSettings;
    this.#onApply(this.#current);
  }

  #schedule(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#flushUnsent(), SEND_DELAY_MS);
  }

  async #flushUnsent(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#unsent.size === 0 && !this.#linkUnsent) return;
    // 前の分の返事を待つ間に変えた項目は、返事の後に送る。並べて送ると順が入れ替わりうる。
    if (this.#sending) return;
    const sent = this.#current;
    const keys = [...this.#unsent];
    const patch: SettingsPatch = {};
    for (const key of keys)
      patch[key] = sent[key] === DEFAULT_SETTINGS[key] ? null : sent[key];
    const linked = this.#linked;
    if (this.#linkUnsent) patch[LINKED_KEY] = linked;
    this.#sending = true;
    const ok = await this.#send(patch).catch(() => false);
    this.#sending = false;
    if (!ok) return;
    if (this.#linked === linked) this.#linkUnsent = false;
    const done = keys.filter((key) => this.#current[key] === sent[key]);
    for (const key of done) this.#unsent.delete(key);
    this.#remember([], done);
    if (this.#unsent.size > 0 || this.#linkUnsent) this.#schedule();
  }

  /** 控えを書き換える。ほかのタブが控えた項目は残す。 */
  #remember(
    added: readonly SettingKey[],
    removed: readonly SettingKey[]
  ): void {
    if (this.#userId === null) return;
    const stored = this.#read();
    const keys = new Set(
      stored?.userId === this.#userId ? stored.keys : undefined
    );
    for (const key of added) keys.add(key);
    for (const key of removed) keys.delete(key);
    this.#write({ userId: this.#userId, keys: [...keys] });
  }

  #read(): Unsent | null {
    try {
      const value: unknown = JSON.parse(
        this.#storage?.getItem(UNSENT_KEY) ?? "null"
      );
      if (typeof value !== "object" || value === null) return null;
      const { userId, keys } = value as Record<string, unknown>;
      if (typeof userId !== "number" || !Array.isArray(keys)) return null;
      return { userId, keys: SYNCED_KEYS.filter((key) => keys.includes(key)) };
    } catch {
      return null;
    }
  }

  #write(unsent: Unsent | null): void {
    try {
      if (unsent === null) this.#storage?.removeItem(UNSENT_KEY);
      else this.#storage?.setItem(UNSENT_KEY, JSON.stringify(unsent));
    } catch {
      // 控えられなくても、送れたかどうかには関わらない。
    }
  }
}

/**
 * 設定とつないだ backstage を古い版に戻した (#1585)。その版の `editor.json` を、アカウントの設定にする。
 * つないでいない作品や、`editor.json` の無い版・読めない版では何もしない。
 */
export async function restoreSettings(
  sketchId: string,
  file: string | undefined,
  load = fetchSettings,
  send = sendSettings
): Promise<void> {
  const content = file === undefined ? null : readSettingsFile(file);
  if (content === null || !("values" in content)) return;
  const answer = await load();
  if (answer?.settings?.[LINKED_KEY] !== sketchId) return;
  const patch: SettingsPatch = {};
  for (const key of SYNCED_KEYS) patch[key] = content.values[key] ?? null;
  await send(patch);
}
