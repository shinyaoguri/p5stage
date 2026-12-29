/**
 * パネルに無い Monaco の設定を `editor.json` に書く (#1585 / ADR 1585 決定 6)。
 *
 * - 書けるものは Monaco の設定の表から作る。版を上げて形が変われば、ここで分かる
 * - パネルが決める項目は、こちらの名前では書けない
 * - エディタを読み取り専用にするような項目は書けない
 */

import { describe, expect, it } from "vitest";
// @ts-expect-error -- 中の部品なので型が無い。画面では `monaco.editor.EditorOptions` から読む。
import { EditorOptions } from "monaco-editor/editor/common/config/editorOptions";

import {
  MonacoLayers,
  mergeOptions,
  monacoOptions,
  monacoSettingTable,
} from "../src/scripts/settings/monaco-settings";

const table = monacoSettingTable(
  Object.values(EditorOptions as Record<string, { name: string }>),
  { minimap: { enabled: false } }
);

describe("書ける項目の表", () => {
  it("パネルに無いものを、VS Code と同じ名前で並べる", () => {
    for (const key of [
      "editor.minimap.enabled",
      "editor.rulers",
      "editor.linkedEditing",
      "editor.hover.delay",
      "editor.guides.bracketPairsHorizontal",
      "editor.scrollbar.scrollByPage",
    ])
      expect(table.has(key), key).toBe(true);
    expect(table.size).toBeGreaterThan(150);
  });

  it("パネルが決めるものと、操作できなくするものは並べない", () => {
    for (const key of [
      "editor.fontSize",
      "editor.minimap",
      "editor.hover.enabled",
      "editor.guides.indentation",
      "editor.quickSuggestions",
      "editor.bracketPairColorization.enabled",
      "editor.padding.top",
      "editor.readOnly",
      "editor.domReadOnly",
      "editor.tabSize",
    ])
      expect(table.has(key), key).toBe(false);
  });

  it("既定から替えてあるものは、その値を既定として見せる", () => {
    expect(table.get("editor.minimap.enabled")).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(table.get("editor.minimap.side")).toMatchObject({
      default: "right",
    });
    for (const schema of table.values())
      expect(JSON.stringify(schema)).not.toMatch(/#editor\./);
  });
});

describe("Monaco に渡す", () => {
  it("名前を入れ子に直し、表に無いものは捨てる", () => {
    expect(
      monacoOptions(
        {
          "editor.minimap.enabled": true,
          "editor.minimap.side": "left",
          "editor.rulers": [80],
          "editor.readOnly": true,
          "editor.fontSize": 99,
          "editor.__proto__.x": 1,
        },
        table
      )
    ).toEqual({ minimap: { enabled: true, side: "left" }, rulers: [80] });
  });

  it("後ろのものほど強く、渡したものは書き換えない", () => {
    const base = { hover: { delay: 1, sticky: true } };
    expect(mergeOptions(base, { hover: { delay: 2 } }, { a: [1] })).toEqual({
      hover: { delay: 2, sticky: true },
      a: [1],
    });
    expect(base).toEqual({ hover: { delay: 1, sticky: true } });
  });
});

describe("重ねる", () => {
  it("開いているスケッチが勝ち、書くのをやめれば backstage の値に戻る", () => {
    const layers = new MonacoLayers();
    const all = '{ "editor.links": false, "editor.rulers": [80] }';
    expect(layers.set(all, '{ "editor.rulers": [100] }')).toEqual({
      "editor.links": false,
      "editor.rulers": [100],
    });
    expect(layers.set(all, '{ "editor.rulers": [100] }')).toBeNull();
    expect(layers.set(all, "")).toMatchObject({ "editor.rulers": [80] });
  });

  it("書き間違えている間は、最後に読めた値のまま", () => {
    const layers = new MonacoLayers();
    layers.set("", '{ "editor.links": false }');
    expect(layers.set("", '{ "editor.links": fal')).toEqual({
      "editor.links": false,
    });
  });
});
