/**
 * `measure-entry.mjs` (#995) の数え方。
 *
 * 並べ方と合計は measure-bundle.mjs と同じ部品なので、ここでは入口から何を辿り、何を数えるか —
 * 静的な import の拾い方・一度ずつ数えること・入口の引き方 — を見る。最後に、一時ディレクトリに
 * ビルド成果物の形だけを作ってスクリプトを走らせ、合計が辿ったファイルの gzip の和になるかを見る。
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  collectStatic,
  pickChunk,
  resolveEntry,
  scriptChunks,
  sourceKey,
  staticImports,
  // @ts-expect-error -- JS のスクリプト (型定義を持たない)。
} from "../measure-entry.mjs";

const SCRIPT = fileURLToPath(new URL("../measure-entry.mjs", import.meta.url));

/** チャンク名 → 中身 の表から、collectStatic に渡す読み手を作る。 */
function reader(chunks: Record<string, string>) {
  return (name: string) => {
    const code = chunks[name];
    if (code === undefined) throw new Error(`${name} は無い`);
    return code;
  };
}

describe("staticImports", () => {
  it("ビルドが書く形の静的な import と re-export を、書かれた順に拾う", () => {
    const code =
      'import{t as e}from"./src.BxyVyRTl.js";import"./side.js";' +
      'export{a as b}from"./re.js";export*from"./all.js";const x=1;export{x};';
    expect(staticImports(code)).toEqual([
      "./src.BxyVyRTl.js",
      "./side.js",
      "./re.js",
      "./all.js",
    ]);
  });

  it("遅延読込・ワーカー・文字列やコメントの中の import は拾わない", () => {
    const code = [
      'import"./a.js";',
      'const lazy=()=>import("./lazy.js");',
      "new Worker(new URL(`/_astro/ts.worker-6C4636xT.js`,import.meta.url),{type:`module`});",
      'const text=`import x from "./in-string.js"`;',
      '// import "./in-comment.js"',
    ].join("\n");
    expect(staticImports(code)).toEqual(["./a.js"]);
  });
});

describe("collectStatic", () => {
  const read = reader({
    "entry.js": 'import"./a.js";import"./b.js";',
    "a.js": 'import"./b.js";import"./entry.js";',
    "b.js": 'const lazy=()=>import("./lazy.js");',
    "lazy.js": "",
    "sub/c.js": 'import"../a.js";',
  });

  it("入口から静的な import を辿り、循環や重なりがあっても一度ずつ返す", () => {
    expect(collectStatic(["entry.js"], read)).toEqual([
      "entry.js",
      "a.js",
      "b.js",
    ]);
  });

  it("入口が複数 (1 つのページが <script> を複数持つ) でも、合わせて一度ずつ数える", () => {
    expect(collectStatic(["b.js", "entry.js"], read)).toEqual([
      "b.js",
      "entry.js",
      "a.js",
    ]);
  });

  it("サブディレクトリのチャンクは、読み込んだ側からの相対パスで解く", () => {
    expect(collectStatic(["sub/c.js"], read)).toEqual([
      "sub/c.js",
      "a.js",
      "b.js",
      "entry.js",
    ]);
  });

  it("相対パスでない import は数え漏れになるので止める", () => {
    // 同じ名前のファイルが成果物にあっても、パッケージ名をファイルとして読まない。
    const bare = reader({
      "entry.js": 'import"monaco-editor";',
      "monaco-editor": "",
    });
    expect(() => collectStatic(["entry.js"], bare)).toThrow(/monaco-editor/);
  });
});

describe("sourceKey", () => {
  it("リポジトリのルートからでも本体からでも、対応表のキーの形にする", () => {
    expect(sourceKey("apps/web/src/pages/edit.astro")).toBe(
      "/src/pages/edit.astro"
    );
    expect(sourceKey("./apps/web/src/pages/edit.astro")).toBe(
      "/src/pages/edit.astro"
    );
    expect(sourceKey("src/pages/edit.astro")).toBe("/src/pages/edit.astro");
  });
});

describe("scriptChunks", () => {
  it("manifest から .astro の <script> のチャンクを、<script> の順に集める", () => {
    const manifest =
      '{"entryModules":{' +
      '"/src/pages/edit.astro?astro&type=script&index=1&lang.ts":"_astro/edit.astro_astro_type_script_index_1_lang.BBBBBBBB.js",' +
      '"/src/pages/edit.astro?astro&type=script&index=0&lang.ts":"_astro/edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js",' +
      '"/src/pages/@[login]/[id].astro?astro&type=script&index=0&lang.ts":"_astro/_id_.astro_astro_type_script_index_0_lang.CCCCCCCC.js",' +
      '"/src/pages/edit.astro@_@astro":"chunks/edit_DDDDDDDD.mjs"}}';
    expect(scriptChunks(manifest)).toEqual(
      new Map([
        [
          "/src/pages/edit.astro",
          [
            "edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js",
            "edit.astro_astro_type_script_index_1_lang.BBBBBBBB.js",
          ],
        ],
        [
          "/src/pages/@[login]/[id].astro",
          ["_id_.astro_astro_type_script_index_0_lang.CCCCCCCC.js"],
        ],
      ])
    );
  });
});

describe("pickChunk", () => {
  const names = [
    "edit.astro_astro_type_script_index_0_lang.M9Z2vfL4.js",
    "index.astro_astro_type_script_index_0_lang.4cCEifbc.js",
    "index.astro_astro_type_script_index_0_lang.Qcn9f_uY.js",
    "ts.worker-6C4636xT.js",
  ];

  it("ハッシュ付きの名前でも、ハッシュを落とした名前でも選べる", () => {
    expect(pickChunk(names, "ts.worker-6C4636xT.js")).toBe(
      "ts.worker-6C4636xT.js"
    );
    expect(pickChunk(names, "ts.worker.js")).toBe("ts.worker-6C4636xT.js");
    expect(
      pickChunk(names, "edit.astro_astro_type_script_index_0_lang.js")
    ).toBe("edit.astro_astro_type_script_index_0_lang.M9Z2vfL4.js");
  });

  it("ハッシュを落とした名前が複数に当たるときは、候補を挙げて止める", () => {
    expect(() =>
      pickChunk(names, "index.astro_astro_type_script_index_0_lang.js")
    ).toThrow(/4cCEifbc.*Qcn9f_uY/);
  });

  it("当たらないときは止める", () => {
    expect(() => pickChunk(names, "nope.js")).toThrow(/nope\.js/);
  });
});

describe("resolveEntry", () => {
  const names = ["edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js"];
  const scripts = () =>
    new Map([
      [
        "/src/pages/edit.astro",
        [
          "edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js",
          "edit.astro_astro_type_script_index_1_lang.BBBBBBBB.js",
        ],
      ],
      [
        "/src/components/ProfileFrame.astro",
        ["ProfileFrame.astro_astro_type_script_index_0_lang.CCCCCCCC.js"],
      ],
    ]);

  it(".astro は対応表から <script> のチャンクを引き、ファイルの無いもの (HTML に埋め込み) は外して知らせる", () => {
    expect(
      resolveEntry("apps/web/src/pages/edit.astro", names, scripts)
    ).toEqual({
      entries: ["edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js"],
      inlined: ["edit.astro_astro_type_script_index_1_lang.BBBBBBBB.js"],
    });
  });

  it("<script> が全部 HTML に埋め込まれていれば、数えるものが無いので止める", () => {
    expect(() =>
      resolveEntry("src/components/ProfileFrame.astro", names, scripts)
    ).toThrow(/埋め込/);
  });

  it("対応表に無い .astro は止める", () => {
    expect(() =>
      resolveEntry("src/components/BarMenu.astro", names, scripts)
    ).toThrow(/BarMenu\.astro/);
  });

  it("チャンク名なら対応表を読まずに選ぶ", () => {
    const unread = () => {
      throw new Error("対応表を読んだ");
    };
    expect(
      resolveEntry(
        "edit.astro_astro_type_script_index_0_lang.js",
        names,
        unread
      )
    ).toEqual({
      entries: ["edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js"],
      inlined: [],
    });
  });
});

describe("measure-entry (ビルド成果物の形で走らせる)", () => {
  let root: string;
  const astro = "apps/web/dist/client/_astro";
  const files = {
    "edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js":
      'import{a}from"./shared.BBBBBBBB.js";const lazy=()=>import("./lazy.CCCCCCCC.js");a();' +
      "const big=`" +
      "edit ".repeat(200) +
      "`;",
    "shared.BBBBBBBB.js": "export function a(){return 1}",
    "lazy.CCCCCCCC.js": "export const l=" + "1,".repeat(500) + "0;",
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "measure-entry-"));
    await mkdir(join(root, astro), { recursive: true });
    await mkdir(join(root, "apps/web/dist/server"), { recursive: true });
    for (const [name, code] of Object.entries(files)) {
      await writeFile(join(root, astro, name), code);
    }
    await writeFile(
      join(root, "apps/web/dist/server/entry.mjs"),
      'const manifest={"entryModules":{"/src/pages/edit.astro?astro&type=script&index=0&lang.ts":"_astro/edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js"}};'
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    const r = spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], {
      encoding: "utf8",
    });
    return { status: r.status, out: r.stdout + r.stderr };
  }

  it("入口と静的に読み込むファイルだけを数え、合計はファイルごとの gzip の和になる", () => {
    const expected = [
      "edit.astro_astro_type_script_index_0_lang.AAAAAAAA.js",
      "shared.BBBBBBBB.js",
    ]
      .map((name) => gzipSync(files[name as keyof typeof files]).byteLength)
      .reduce((sum, bytes) => sum + bytes, 0);
    const r = run("apps/web/src/pages/edit.astro");
    expect(r.status).toBe(0);
    expect(r.out).toContain(`**合計 (2 個)**`);
    expect(r.out).toContain(`(${expected} B)`);
    expect(r.out).toContain("| shared.js |");
    expect(r.out).not.toContain("lazy");
  });

  it("ビルドしていなければ、先にビルドするよう言って止める", async () => {
    await rm(join(root, "apps/web/dist"), { recursive: true, force: true });
    const r = run("apps/web/src/pages/edit.astro");
    expect(r.status).toBe(1);
    expect(r.out).toContain("npm run build");
  });
});
