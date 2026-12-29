/**
 * `editor.json` を読み書きする (#1585 / ADR 1585)。
 *
 * 書くのは変えた項目だけ。コメントと末尾のカンマは許し、1 項目を書き換えても、ほかの所には触らない。
 */

import {
  applyEdits,
  createScanner,
  getNodeValue,
  modify,
  parseTree,
  type Edit,
  type Node,
  type ParseError,
} from "jsonc-parser";

import {
  SETTING_DEFS,
  type EditorSettings,
  type SettingDef,
  type SettingKey,
} from "./definitions";
import { acceptValue } from "./settings";

export type SettingValues = Partial<EditorSettings>;

/** 何も決めていない `editor.json`。 */
export const EMPTY_SETTINGS_FILE = "{}\n";

/** パネルに無い、Monaco の設定の名前の頭 (monaco-settings.ts)。 */
export const MONACO_PREFIX = "editor.";

/** 書き間違えていて読めなければ、その行 (1 から)。 */
export type SettingsFileContent =
  | {
      readonly values: SettingValues;
      /** パネルに無い設定。使えるかは確かめていない。 */
      readonly monaco: Readonly<Record<string, unknown>>;
    }
  | { readonly brokenLine: number };

const lineAt = (text: string, offset: number): number =>
  text.slice(0, offset).split("\n").length;

/** 知らない項目と、その項目に使えない値は、書いていないのと同じに扱う。 */
export function readSettingsFile(text: string): SettingsFileContent {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, {
    allowTrailingComma: true,
    allowEmptyContent: true,
  });
  const error = errors[0];
  if (error !== undefined) return { brokenLine: lineAt(text, error.offset) };
  if (root === undefined) return { values: {}, monaco: {} };
  if (root.type !== "object") return { brokenLine: lineAt(text, root.offset) };

  const values: Record<string, unknown> = {};
  const monaco: Record<string, unknown> = {};
  for (const property of root.children ?? []) {
    const [name, value] = property.children as [Node, Node | undefined];
    const key = name.value as string;
    // 同じ項目が 2 つあれば先のほう。書き換えるのも先のほうなので、そろえる。
    if (key.startsWith(MONACO_PREFIX) && !Object.hasOwn(monaco, key)) {
      if (value !== undefined) monaco[key] = getNodeValue(value);
      continue;
    }
    if (!Object.hasOwn(SETTING_DEFS, key) || Object.hasOwn(values, key))
      continue;
    const def: SettingDef = SETTING_DEFS[key as SettingKey];
    const accepted = acceptValue(def, value?.value);
    if (accepted !== undefined) values[key] = accepted;
  }
  return { values: values as SettingValues, monaco };
}

/** `from` より後ろの、空白とコメントを飛ばした先にあるカンマ。無ければ null。 */
function commaAfter(text: string, from: number): number | null {
  const scanner = createScanner(text, true);
  scanner.setPosition(from);
  scanner.scan();
  const offset = scanner.getTokenOffset();
  return text[offset] === "," ? offset : null;
}

/**
 * 項目を 1 つ消す。`modify` で消すと、隣の項目のコメントまで消えることがあるので、消すのは項目と
 * カンマだけにする。その行に何も残らなければ、行ごと消す。
 */
function removeSetting(text: string, key: string): string {
  const properties = parseTree(text, [], {
    allowTrailingComma: true,
  })?.children;
  const index =
    properties?.findIndex((item) => item.children?.[0]?.value === key) ?? -1;
  const property = properties?.[index];
  if (property === undefined) return text;

  let start = property.offset;
  let end = start + property.length;
  const own = commaAfter(text, end);
  const before = properties?.[index - 1];
  // 最後の項目なら、残る項目の後ろのカンマが余る。
  const comma =
    own ??
    (before === undefined
      ? null
      : commaAfter(text, before.offset + before.length));
  const edits: Edit[] = [];
  if (comma === end) end += 1;
  else if (comma !== null)
    edits.push({ offset: comma, length: 1, content: "" });

  while (/[ \t]/.test(text[end] ?? "")) end += 1;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  if (text.slice(lineStart, start).trim() === "" && text[end] === "\n") {
    start = lineStart;
    end += 1;
  }
  edits.push({ offset: start, length: end - start, content: "" });
  return applyEdits(text, edits);
}

/** 項目を書き換えた中身。undefined は項目ごと消す。読める中身にだけ使う。 */
export function writeSettings(
  text: string,
  changes: Readonly<Partial<Record<SettingKey, unknown>>>
): string {
  let next = text;
  for (const [key, value] of Object.entries(changes)) {
    next =
      value === undefined
        ? removeSetting(next, key)
        : applyEdits(
            next,
            modify(next, [key], value, {
              formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
            })
          );
  }
  return next;
}
