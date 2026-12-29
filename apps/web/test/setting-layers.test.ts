/**
 * 設定のパネルと `editor.json` を連動させる (#1585 / ADR 1585)。
 *
 * - `editor.json` には変えた項目だけを書き、コメントと並びを残す
 * - 「最初の値 → すべてのスケッチ → 開いているスケッチ」の順に重ね、どちらで変えてももう一方に映る
 * - 書き間違えている間は、最後に読めた値で動かし、パネルからは書かない
 * - 人の backstage に書いてある設定は、答える前に自分の設定を替えない
 */

import { describe, expect, it, vi } from "vitest";

import type { EditorSettings } from "../src/scripts/settings/definitions";
import {
  SettingLayers,
  type SettingsFileRole,
} from "../src/scripts/settings/setting-layers";
import { DEFAULT_SETTINGS } from "../src/scripts/settings/settings";
import {
  readSettingsFile,
  writeSettings,
} from "../src/scripts/settings/settings-file";
import {
  SettingsFileLink,
  settingsFileRole,
  type OpenedPlace,
} from "../src/scripts/settings/settings-file-link";
import { settingsFileSchema } from "../src/scripts/settings/settings-schema";

describe("editor.json を読む", () => {
  it("コメントと末尾のカンマを許し、知らない項目と使えない値は飛ばす", () => {
    expect(
      readSettingsFile(`// 自分用
{
  "fontSize": 24, /* 大きめ */
  "lineNumbers": "maybe",
  "cursorColor": "#ABCDEF",
  "lineHeight": 99,
  "monaco": { "a": 1 },
  "editor.minimap.enabled": true,
  "editor.rulers": [80],
  "editor.rulers": [100],
}
`)
    ).toEqual({
      values: { fontSize: 24, cursorColor: "#abcdef", lineHeight: 2 },
      monaco: { "editor.minimap.enabled": true, "editor.rulers": [80] },
    });
    for (const empty of ["", "\n", "// まだ何も", "{}"])
      expect(readSettingsFile(empty)).toEqual({ values: {}, monaco: {} });
  });

  it("読めなければ、その行を返す", () => {
    expect(
      readSettingsFile('{\n  "fontSize": 24\n  "folding": true\n}')
    ).toEqual({ brokenLine: 3 });
    expect(readSettingsFile('{ "fontSize": ')).toHaveProperty("brokenLine", 1);
    expect(readSettingsFile("[1]")).toHaveProperty("brokenLine", 1);
  });
});

describe("editor.json を書き換える", () => {
  const text = `{
  // 会場用に大きく
  "fontSize": 24,
  "folding": true
}
`;

  it("ほかの項目・コメント・並びには触らない", () => {
    expect(writeSettings(text, { fontSize: 30 })).toBe(
      text.replace("24", "30")
    );
    expect(writeSettings(text, { lineHeight: 2 })).toBe(
      text.replace("true\n", 'true,\n  "lineHeight": 2\n')
    );
    expect(writeSettings(text, { folding: undefined })).toBe(
      text.replace(',\n  "folding": true', "")
    );
  });

  it.each([
    ['{ "folding": true, "fontSize": 24 }', '{ "fontSize": 24 }'],
    ['{ "fontSize": 24, "folding": true }', '{ "fontSize": 24 }'],
    ['{ "folding": true, }', "{ }"],
    ['{\n  "folding": true\n}\n', "{\n}\n"],
    [
      '{\n  "folding": true, // 畳む\n  // 会場用\n  "fontSize": 24,\n}',
      '{\n  // 畳む\n  // 会場用\n  "fontSize": 24,\n}',
    ],
    [
      '{\n  "fontSize": 24, // 大きめ\n  "folding": true\n}',
      '{\n  "fontSize": 24 // 大きめ\n}',
    ],
  ])("消すのは項目とカンマだけ: %j", (before, after) => {
    expect(writeSettings(before, { folding: undefined })).toBe(after);
  });

  it("空から作れて、無い項目を消しても壊れない", () => {
    expect(writeSettings("{}\n", { fontSize: 24 })).toBe(
      '{\n  "fontSize": 24\n}\n'
    );
    for (const empty of ["", "// まだ何も\n", "{}\n"]) {
      expect(writeSettings(empty, { fontSize: undefined })).toBe(empty);
      expect(readSettingsFile(writeSettings(empty, { fontSize: 24 }))).toEqual({
        values: { fontSize: 24 },
        monaco: {},
      });
    }
  });
});

/** 作品を 1 つ開いたエディタ。`edit` が手で書き換えること。 */
function open(
  file: string | null,
  role: SettingsFileRole = "sketch",
  all: Partial<EditorSettings> = {}
) {
  const kept = vi.fn();
  const broken = vi.fn();
  const written = vi.fn();
  const self = {
    file,
    kept,
    broken,
    written,
    layers: null as unknown as SettingLayers,
    edit(text: string | null) {
      self.file = text;
      self.layers.fileChanged();
    },
  };
  self.layers = new SettingLayers({
    initial: { ...DEFAULT_SETTINGS, ...all } as EditorSettings,
    role,
    readFile: () => self.file,
    writeFile: (text, by) => {
      self.file = text;
      written(by);
      // エディタは、書いた知らせをその場で返す。
      self.layers.fileChanged();
    },
    onAll: kept,
    onChange: () => {},
    onBroken: broken,
  });
  return self;
}

describe("開いているスケッチの設定", () => {
  it("すべてのスケッチの値に重なり、決めた所が分かる", () => {
    const { layers } = open('{ "fontSize": 24 }', "sketch", {
      fontSize: 18,
      folding: true,
    });
    expect(layers.current).toMatchObject({ fontSize: 24, folding: true });
    expect(layers.all.fontSize).toBe(18);
    expect(
      (["fontSize", "folding", "lineHeight"] as const).map((key) =>
        layers.origin(key)
      )
    ).toEqual(["sketch", "all", "default"]);
  });

  it("パネルで変えると editor.json ができ、外すと上の段の値に戻る", () => {
    const editor = open(null, "sketch", { fontSize: 18 });
    editor.layers.change("fontSize", 24, "sketch");
    expect(editor.file).toBe('{\n  "fontSize": 24\n}\n');
    expect(editor.layers.current.fontSize).toBe(24);
    editor.layers.clear("fontSize");
    expect(editor.layers.current.fontSize).toBe(18);
    expect(editor.kept).not.toHaveBeenCalled();
  });

  it("ファイルを直すと映り、消すと外れる", () => {
    const editor = open("{}");
    editor.edit('{ "fontSize": 30 }');
    expect(editor.layers.current.fontSize).toBe(30);
    editor.edit(null);
    expect(editor.layers.overridden).toBe(false);
  });

  it("公開範囲の既定と、端末ごとの項目は決められない", () => {
    const { layers } = open(
      '{ "defaultVisibility": "public", "layout": "split", "splitRatio": 0.3 }'
    );
    expect(layers.current).toEqual(DEFAULT_SETTINGS);
    layers.change("defaultVisibility", "public", "sketch");
    expect(layers.all.defaultVisibility).toBe("public");
  });

  it("書き間違えている間は最後の値のまま、パネルからは書かずに行を知らせる", () => {
    const editor = open('{ "fontSize": 24 }');
    const broken = '{\n  "fontSize": 24\n  "folding": true\n}';
    editor.edit(broken);
    expect(editor.layers.current.fontSize).toBe(24);
    editor.layers.change("fontSize", 30, "sketch");
    expect(editor.file).toBe(broken);
    expect(editor.broken).toHaveBeenCalledWith(3);
    // すべてのスケッチの側は、この作品のファイルと関係なく変えられる。
    editor.layers.change("fontSize", 40, "all");
    expect(editor.layers.all.fontSize).toBe(40);
  });
});

describe("backstage の editor.json", () => {
  const linked = (file: string | null, all: Partial<EditorSettings> = {}) => {
    const editor = open(file, "unused", all);
    editor.layers.setRole("all");
    return editor;
  };

  it("開くと今の設定が入り、パネルとファイルのどちらで変えても揃う", () => {
    const editor = linked(null, { fontSize: 24, splitRatio: 0.7 });
    expect(editor.file).toBe('{\n  "fontSize": 24\n}\n');
    editor.layers.change("folding", true, "all");
    editor.layers.change("fontSize", DEFAULT_SETTINGS.fontSize, "all");
    expect(editor.file).toBe('{\n  "folding": true\n}\n');
    editor.edit('{ "lineHeight": 2 } // 手で');
    expect(editor.kept).toHaveBeenLastCalledWith({
      ...DEFAULT_SETTINGS,
      lineHeight: 2,
      splitRatio: 0.7,
    });
    expect(editor.file).toBe('{ "lineHeight": 2 } // 手で');
  });

  it("保存した版より後にパネルで変えていれば、アカウントの値に合わせる", () => {
    const editor = linked('{ "fontSize": 24, /* 残す */ "folding": true }', {
      fontSize: 30,
    });
    expect(editor.layers.all).toMatchObject({ fontSize: 30, folding: false });
    expect(editor.file).toContain('"fontSize": 30');
    expect(editor.file).toContain("/* 残す */");
    expect(editor.kept).not.toHaveBeenCalled();
    expect(editor.written).toHaveBeenCalledWith("all");
  });

  it("ほかのタブの変更が映り、ファイルを消しても足しても設定は残る", () => {
    const editor = linked("{}");
    editor.layers.receive({ ...DEFAULT_SETTINGS, fontSize: 24 });
    expect(readSettingsFile(editor.file ?? "")).toEqual({
      values: { fontSize: 24 },
      monaco: {},
    });
    editor.edit(null);
    editor.edit("");
    expect(editor.layers.all.fontSize).toBe(24);
    expect(readSettingsFile(editor.file ?? "")).toEqual({
      values: { fontSize: 24 },
      monaco: {},
    });
  });

  it("書き間違えている間は、パネルで変えられない", () => {
    const editor = linked('{ "fontSize": 24 }', { fontSize: 24 });
    editor.edit('{ "fontSize": 24');
    editor.layers.change("fontSize", 30, "all");
    expect(editor.layers.all.fontSize).toBe(24);
    expect(editor.broken).toHaveBeenCalledWith(1);
    expect(editor.kept).not.toHaveBeenCalled();
  });
});

describe("どの段として扱うか", () => {
  const place = (overrides: Partial<OpenedPlace> = {}): OpenedPlace => ({
    usable: true,
    safe: false,
    sketchId: "mine",
    named: true,
    backstageId: "mine",
    linkedId: "mine",
    ...overrides,
  });

  it.each([
    ["人の教材", { usable: false }, "unused"],
    [
      "セーフモードで開いたほかの作品",
      { safe: true, backstageId: "first" },
      "unused",
    ],
    ["セーフモードで開いた自分の backstage", { safe: true }, "all"],
    [
      "backstage でない作品",
      { named: false, backstageId: undefined },
      "sketch",
    ],
    ["2 つ目の backstage", { backstageId: "first" }, "sketch"],
    ["答えを待っている", { backstageId: undefined }, "waiting"],
    ["つないだかが分からない", { linkedId: undefined }, "waiting"],
    ["自分の backstage", {}, "all"],
    ["作っている途中", { sketchId: null, backstageId: null }, "all"],
  ] as const)("%s", (_, overrides, role) => {
    expect(settingsFileRole(place(overrides))).toBe(role);
  });

  function visit(file: string, linkedId: string | null, answer = true) {
    const editor = open(file, "unused", { folding: true });
    const at = { place: place({ linkedId }) };
    const ask = vi.fn(() => Promise.resolve(answer));
    const link = vi.fn();
    const role = new SettingsFileLink({
      layers: editor.layers,
      place: () => at.place,
      ask,
      link,
    });
    return { ...editor, at, ask, link, role, layers: editor.layers };
  }

  it("初めての backstage に違う設定があれば、尋ねてから替える", async () => {
    const theirs = '{ "fontSize": 30, "defaultVisibility": "public" }';
    const yes = visit(theirs, null);
    yes.role.sync();
    yes.role.sync();
    expect(yes.layers.all.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    await vi.waitFor(() => expect(yes.link).toHaveBeenCalledWith("mine"));
    expect(yes.ask).toHaveBeenCalledExactlyOnceWith(["fontSize"]);
    expect(yes.layers.all).toEqual({
      ...DEFAULT_SETTINGS,
      folding: true,
      fontSize: 30,
    });

    const no = visit(theirs, "another", false);
    no.role.sync();
    await vi.waitFor(() => expect(no.link).toHaveBeenCalledWith("mine"));
    expect(no.layers.all).toEqual({ ...DEFAULT_SETTINGS, folding: true });
    expect(no.kept).not.toHaveBeenCalled();
  });

  it("つないだ backstage と、違いの無い backstage では尋ねない", () => {
    for (const visited of [
      visit('{ "fontSize": 30 }', "mine"),
      visit("{}", null),
    ]) {
      visited.role.sync();
      expect(visited.ask).not.toHaveBeenCalled();
      expect(visited.layers.role).toBe("all");
      expect(visited.link).toHaveBeenCalledWith("mine");
    }
  });

  it("自分の未保存の作品に backstage と付けると、効いている値がそのまま残る", () => {
    const visited = visit('{ "fontSize": 30 }', null);
    visited.at.place = place({
      sketchId: null,
      named: false,
      backstageId: null,
    });
    visited.role.sync();
    expect(visited.layers.role).toBe("sketch");
    visited.at.place = place({ sketchId: null, backstageId: null });
    visited.role.sync();
    expect(visited.layers.all).toMatchObject({ fontSize: 30, folding: true });
    expect(visited.ask).not.toHaveBeenCalled();
  });
});

it("補完の表は、ファイルに書ける項目をすべて説明する", () => {
  const { properties } = settingsFileSchema(
    "ja",
    new Map([["editor.rulers", { type: "array" }]])
  ).schema;
  expect(properties).not.toHaveProperty("layout");
  expect(properties).toHaveProperty(["editor.rulers"], { type: "array" });
  expect(properties.fontSize).toMatchObject({
    type: "number",
    description: expect.stringMatching(/./) as unknown,
    default: DEFAULT_SETTINGS.fontSize,
  });
});
