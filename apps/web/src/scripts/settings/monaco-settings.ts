/**
 * `editor.json` に書ける、パネルに無い設定 (#1585 / ADR 1585 決定 6)。
 *
 * 名前は VS Code の `settings.json` と同じ (`"editor.minimap.enabled"`)。書ける項目も補完の説明も、Monaco が
 * 持つ設定の表から作り、こちらでは持たない。パネルが決める項目は、こちらの名前では書けない。同じ項目を
 * 2 か所で決められると、どちらが強いかを覚える必要が出る。
 *
 * エディタを読み取り専用にするような項目は Monaco の表に無いので、書いても効かない。
 */

import { editorOptionsFor } from "./editor-options";
import { MONACO_PREFIX, readSettingsFile } from "./settings-file";
import { DEFAULT_SETTINGS } from "./settings";

/** 名前 (`editor.minimap.enabled`) → 値。 */
export type MonacoValues = Readonly<Record<string, unknown>>;

/** Monaco の設定の表の 1 行。`schema` は公開の型には無い。 */
interface MonacoOption {
  readonly name: string;
  readonly schema?: object;
}

/** 名前 → 補完と確かめに使う JSON schema。 */
export type MonacoSettingTable = ReadonlyMap<string, object>;

const isGroup = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** まとまり (`{ minimap: { enabled } }`) を、`editor.json` の名前に開く。 */
function flatten(options: object, prefix = MONACO_PREFIX): MonacoValues {
  return Object.fromEntries(
    Object.entries(options).flatMap(([name, value]) =>
      isGroup(value)
        ? Object.entries(flatten(value, `${prefix}${name}.`))
        : [[prefix + name, value]]
    )
  );
}

/** エディタのほうで決めるもの。パネルの項目のほかに、下の余白と、モデルが持つ括弧の色分け。 */
const DECIDED: readonly string[] = [
  ...Object.keys(flatten(editorOptionsFor(DEFAULT_SETTINGS))),
  `${MONACO_PREFIX}padding`,
  `${MONACO_PREFIX}bracketPairColorization`,
];

const isDecided = (key: string): boolean =>
  DECIDED.some(
    (decided) =>
      decided === key ||
      decided.startsWith(`${key}.`) ||
      key.startsWith(`${decided}.`)
  );

/** 説明の中の `#editor.links#` は、VS Code がその設定へのリンクにする書き方。名前だけにする。 */
const plainReferences = (schema: object): object =>
  Object.fromEntries(
    Object.entries(schema).map(([name, value]) => [
      name,
      typeof value === "string"
        ? value.replace(/#(editor\.[\w.]+)#/g, "$1")
        : value,
    ])
  );

/** `defaults` は、Monaco の既定から替えてあるもの。 */
export function monacoSettingTable(
  options: readonly MonacoOption[],
  defaults: object = {}
): MonacoSettingTable {
  const own = flatten(defaults);
  const table = new Map<string, object>();
  for (const { name, schema } of options) {
    if (schema === undefined) continue;
    const single = "type" in schema || "anyOf" in schema;
    const entries = single
      ? [[MONACO_PREFIX + name, schema] as const]
      : Object.entries(schema as Record<string, object>);
    for (const [key, value] of entries) {
      if (isDecided(key)) continue;
      table.set(key, {
        ...plainReferences(value),
        ...(key in own && { default: own[key] }),
      });
    }
  }
  return table;
}

/** 後ろのものほど強い。まとまりの中は、項目ごとに重ねる。 */
export function mergeOptions(
  ...layers: readonly object[]
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer)) {
      const before = merged[name];
      merged[name] =
        isGroup(value) && isGroup(before)
          ? mergeOptions(before, value)
          : isGroup(value)
            ? mergeOptions(value)
            : value;
    }
  }
  return merged;
}

/** Monaco に渡す形にする。表に無い項目は捨てる。 */
export function monacoOptions(
  values: MonacoValues,
  table: MonacoSettingTable
): Record<string, unknown> {
  const options = Object.entries(values)
    .filter(([key]) => table.has(key))
    .map(([key, value]) =>
      key
        .slice(MONACO_PREFIX.length)
        .split(".")
        .reduceRight<unknown>((inner, name) => ({ [name]: inner }), value)
    );
  return mergeOptions(...(options as object[]));
}

/** 「すべてのスケッチ → 開いているスケッチ」の順に重ねる。書き間違えている間は、最後に読めた値のまま。 */
export class MonacoLayers {
  readonly #read = new Map<
    "all" | "open",
    { text: string; values: MonacoValues }
  >();

  /** 変わっていなければ null。 */
  set(all: string, open: string): MonacoValues | null {
    const changed = [this.#update("all", all), this.#update("open", open)];
    if (!changed.includes(true)) return null;
    return {
      ...this.#read.get("all")?.values,
      ...this.#read.get("open")?.values,
    };
  }

  #update(layer: "all" | "open", text: string): boolean {
    const last = this.#read.get(layer);
    if (last?.text === text) return false;
    const content = readSettingsFile(text);
    this.#read.set(layer, {
      text,
      values: "values" in content ? content.monaco : (last?.values ?? {}),
    });
    return true;
  }
}
