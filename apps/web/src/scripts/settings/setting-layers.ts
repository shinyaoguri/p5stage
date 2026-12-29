/**
 * エディタの設定を重ねる (#1585 / ADR 1585)。
 *
 * 「最初の値 → すべてのスケッチ → 開いているスケッチ」の順に重ね、下の段が勝つ。すべてのスケッチの値は
 * 端末とアカウントが持ち (settings-store.ts・settings-sync.ts)、開いているスケッチの値はその作品の
 * `editor.json` が持つ。backstage を開いている間は、その `editor.json` がすべてのスケッチの値を映す。
 *
 * パネルとファイルのどちらで変えても、ここを通ってもう一方に映る。
 */

import type { EditorSettings, SettingKey } from "./definitions";
import { DEFAULT_SETTINGS, SYNCED_KEYS, withSetting } from "./settings";
import {
  EMPTY_SETTINGS_FILE,
  readSettingsFile,
  writeSettings,
  type SettingValues,
} from "./settings-file";

/** 値を決める段。 */
export type SettingScope = "all" | "sketch";
export type SettingOrigin = "default" | SettingScope;

/** 開いている作品の `editor.json` の役目。`unused` なら当てず、書きもしない。 */
export type SettingsFileRole = SettingScope | "unused";

/** 個別の作品や人の backstage からは決めさせない項目。公開範囲が知らないうちに変わらないようにする。 */
const OWN_KEYS: ReadonlySet<SettingKey> = new Set<SettingKey>([
  "defaultVisibility",
]);

/** 開いている作品の `editor.json` で決められる項目。 */
export const SKETCH_KEYS: readonly SettingKey[] = SYNCED_KEYS.filter(
  (key) => !OWN_KEYS.has(key)
);

const pick = (values: SettingValues, keys: readonly SettingKey[]) =>
  Object.fromEntries(
    keys.filter((key) => key in values).map((key) => [key, values[key]])
  ) as SettingValues;

export interface SettingLayersOptions {
  /** すべてのスケッチの値。 */
  readonly initial: EditorSettings;
  readonly role: SettingsFileRole;
  /** 開いている作品の `editor.json`。無ければ null。 */
  readFile(): string | null;
  writeFile(text: string, role: SettingScope): void;
  /** すべてのスケッチの値が変わった。端末とアカウントに残す。 */
  onAll(settings: EditorSettings): void;
  /** 画面に出すものが変わった。 */
  onChange(): void;
  /** 書き間違えていて、パネルからは書けなかった。 */
  onBroken(line: number): void;
}

export class SettingLayers {
  readonly #options: SettingLayersOptions;
  #all: EditorSettings;
  #sketch: SettingValues = {};
  #role: SettingsFileRole;
  /** 最後に見たファイルの中身。 */
  #text: string | null;

  constructor(options: SettingLayersOptions) {
    this.#options = options;
    this.#all = options.initial;
    this.#role = options.role;
    this.#text = options.readFile();
    if (options.role === "sketch") this.#sketch = this.#readSketch();
  }

  /** すべてのスケッチの値。 */
  get all(): EditorSettings {
    return this.#all;
  }

  /** いま効いている値。 */
  get current(): EditorSettings {
    return { ...this.#all, ...this.#sketch };
  }

  get role(): SettingsFileRole {
    return this.#role;
  }

  /** 開いている作品が決めている項目があるか。 */
  get overridden(): boolean {
    return Object.keys(this.#sketch).length > 0;
  }

  /** いまの値を、どこで決めたか。 */
  origin(key: SettingKey): SettingOrigin {
    if (key in this.#sketch) return "sketch";
    return this.#all[key] === DEFAULT_SETTINGS[key] ? "default" : "all";
  }

  /** 1 項目を変える。開いている作品で決められない項目は、すべてのスケッチの側で変える。 */
  change(key: SettingKey, value: unknown, scope: SettingScope): void {
    if (
      scope === "sketch" &&
      this.#role === "sketch" &&
      SKETCH_KEYS.includes(key)
    ) {
      this.#putSketch({ [key]: value });
      return;
    }
    this.#changeAll(
      withSetting(this.#all, key, value as EditorSettings[typeof key])
    );
  }

  /** 開いている作品で決めるのをやめる。省くとすべての項目。 */
  clear(key?: SettingKey): void {
    const keys = key === undefined ? Object.keys(this.#sketch) : [key];
    this.#putSketch(
      Object.fromEntries(keys.map((cleared) => [cleared, undefined]))
    );
  }

  /** すべてのスケッチの値を、最初の値に戻す。 */
  reset(): void {
    this.#changeAll(DEFAULT_SETTINGS);
  }

  /** ほかのタブか、ほかの端末で変わった、すべてのスケッチの値を受ける。 */
  receive(settings: EditorSettings): void {
    this.#all = settings;
    if (this.#role === "all") this.#writeAll();
    this.#options.onChange();
  }

  /** 開いている作品の `editor.json` が変わったかもしれない。変わっていれば読む。 */
  fileChanged(): void {
    const text = this.#options.readFile();
    if (text === this.#text) return;
    const added = this.#text === null;
    this.#text = text;
    if (this.#role === "sketch") {
      this.#sketch = this.#readSketch();
      this.#options.onChange();
    }
    if (this.#role !== "all" || text === null) return;
    // 消えただけ・足しただけのファイルは、設定を初めに戻すと言っていない。
    if (added) {
      this.#writeAll();
      return;
    }
    const content = readSettingsFile(text);
    if (!("values" in content)) return;
    this.#keepAll(this.#from(DEFAULT_SETTINGS, content.values, SYNCED_KEYS));
  }

  /** backstage として当てたときの、すべてのスケッチの値。 */
  get proposed(): EditorSettings {
    return this.#from(this.#all, this.#fileValues(), SKETCH_KEYS);
  }

  /** backstage として当てると、いまの設定から替わる項目。 */
  differences(): readonly SettingKey[] {
    const next = this.proposed;
    return SKETCH_KEYS.filter((key) => next[key] !== this.#all[key]);
  }

  /**
   * ファイルの役目が決まったか、変わった。すべてのスケッチの値とつなぐときは、`keepFile` なら
   * ファイルに書いてある項目を採り、それ以外は今の設定をファイルに書く。
   */
  setRole(role: SettingsFileRole, keepFile = false): void {
    if (role === this.#role) return;
    this.#role = role;
    this.#text = this.#options.readFile();
    this.#sketch = {};
    if (role === "sketch") this.#sketch = this.#readSketch();
    if (role === "all") {
      if (keepFile) {
        this.#all = this.proposed;
        this.#options.onAll(this.#all);
      }
      this.#writeAll();
    }
    this.#options.onChange();
  }

  /** `base` に、ファイルの値を重ねる。端末ごとの項目は今のまま。 */
  #from(
    base: EditorSettings,
    values: SettingValues,
    keys: readonly SettingKey[]
  ): EditorSettings {
    return {
      ...this.#all,
      ...pick(base, SYNCED_KEYS),
      ...pick(values, keys),
    };
  }

  #fileValues(): SettingValues {
    const content = readSettingsFile(this.#text ?? "");
    return "values" in content ? content.values : {};
  }

  /** 書き間違えている間は、最後に読めた値のまま。 */
  #readSketch(): SettingValues {
    const content = readSettingsFile(this.#text ?? "");
    return "values" in content
      ? pick(content.values, SKETCH_KEYS)
      : this.#sketch;
  }

  #changeAll(next: EditorSettings): void {
    const before = this.#all;
    this.#all = next;
    if (this.#role === "all" && !this.#writeAll()) {
      this.#all = before;
      this.#refuse();
      return;
    }
    this.#options.onAll(next);
    this.#options.onChange();
  }

  #keepAll(next: EditorSettings): void {
    if (SYNCED_KEYS.every((key) => next[key] === this.#all[key])) return;
    this.#all = next;
    this.#options.onAll(next);
    this.#options.onChange();
  }

  #putSketch(changes: Partial<Record<SettingKey, unknown>>): void {
    if (this.#role !== "sketch") return;
    if (!this.#write(changes, "sketch")) {
      this.#refuse();
      return;
    }
    this.#sketch = this.#readSketch();
    this.#options.onChange();
  }

  /** ファイルを、すべてのスケッチの値に合わせる。合っている所には触らない。 */
  #writeAll(): boolean {
    const values = this.#fileValues();
    const changes: Partial<Record<SettingKey, unknown>> = {};
    for (const key of SYNCED_KEYS) {
      const wanted = this.#all[key];
      if ((values[key] ?? DEFAULT_SETTINGS[key]) === wanted) continue;
      changes[key] = wanted === DEFAULT_SETTINGS[key] ? undefined : wanted;
    }
    return this.#write(changes, "all");
  }

  /** 書き間違えているファイルには書かずに false。 */
  #write(
    changes: Partial<Record<SettingKey, unknown>>,
    role: SettingScope
  ): boolean {
    const text = this.#text ?? EMPTY_SETTINGS_FILE;
    if ("brokenLine" in readSettingsFile(text)) return false;
    const next = writeSettings(text, changes);
    if (next === this.#text) return true;
    // 書いた知らせがすぐ `fileChanged` に戻るので、先に覚える。
    this.#text = next;
    this.#options.writeFile(next, role);
    return true;
  }

  /** パネルの表示を元に戻し、直す所を知らせる。 */
  #refuse(): void {
    const content = readSettingsFile(this.#text ?? "");
    this.#options.onChange();
    if ("brokenLine" in content) this.#options.onBroken(content.brokenLine);
  }
}
