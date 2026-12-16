/**
 * 読み込み関数の文字列引数に出す補完の読み取り (Issue #104 の段階 3)。
 *
 * 候補が実際にリストへ出るかは E2E (e2e/completion.spec.ts) が見る。ここで固定するのは
 * ブラウザを立てずに確かめられる 2 つの境界。
 *
 * - **どこで出すか**。関係の無い文字列 (`text("`) や 2 つ目以降の引数に出ると、
 *   打つたびに邪魔になる。出るべき場所で出ないのは気付けるが、こちらは気付きにくい
 * - **何を出すか**。読めない形式のアセットを候補に出すと、選んだものが実行時に
 *   静かに失敗する — 補完が消そうとしている詰まり方そのもの
 */

import {
  ASSET_MANIFEST_FILE,
  ASSET_TYPES,
  serializeAssetManifest,
  type AssetEntry,
  type AssetMime,
} from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  LOADER_NAMES,
  escapeForStringLiteral,
  loadableNames,
  loaderAcceptsMime,
  loaderStringContext,
  type LoaderProject,
} from "../src/scripts/editor/loader-completion";

/** カーソルの位置を `|` で書いた 1 行から、文脈を判定する。 */
function contextAt(line: string) {
  const cursor = line.indexOf("|");
  if (cursor === -1) throw new Error("カーソル (|) がありません");
  return loaderStringContext(line.slice(0, cursor), line.slice(cursor + 1));
}

function entry(mime: AssetMime, seed = "a"): AssetEntry {
  return { sha256: seed.repeat(64), size: 1024, mime };
}

/** 作品の姿を作る。`assets` を渡さなければ assets.json の無い作品。 */
function project(
  assets: Record<string, AssetEntry> | null,
  fileNames: readonly string[] = ["index.html", "style.css", "sketch.js"]
): LoaderProject {
  return {
    fileNames:
      assets === null ? fileNames : [...fileNames, ASSET_MANIFEST_FILE],
    manifest:
      assets === null ? null : serializeAssetManifest({ version: 1, assets }),
  };
}

/** 候補の名前だけを取り出す。 */
function names(
  loader: Parameters<typeof loadableNames>[0],
  from: LoaderProject
) {
  return loadableNames(loader, from).map((candidate) => candidate.name);
}

/** 形式ごとに 1 つずつ持つ作品。 */
const MIXED = project({
  "beep.wav": entry("audio/wav"),
  "cat.png": entry("image/png"),
  "cube.obj": entry("model/obj"),
  "data.json": entry("application/json"),
  "font.ttf": entry("font/ttf"),
  "notes.txt": entry("text/plain"),
  "table.csv": entry("text/csv"),
});

describe("loaderStringContext", () => {
  it("開いたばかりの文字列は、空の中身として読む", () => {
    // Monaco は引用符を自動で閉じるので、打った直後はこの形になる。
    expect(contextAt('loadImage("|")')).toEqual({
      loader: "loadImage",
      quote: '"',
      start: 11,
      end: 11,
      typed: "",
    });
  });

  it("引用符は 3 種類とも受ける", () => {
    expect(contextAt("loadImage('|')")?.quote).toBe("'");
    expect(contextAt("loadImage(`|`)")?.quote).toBe("`");
    expect(contextAt('loadImage("|")')?.quote).toBe('"');
  });

  it("途中まで打った名前は、頭から閉じの引用符の手前までが置き換える範囲になる", () => {
    const context = contextAt('  img = await loadImage("ca|t.png");');
    expect(context).toMatchObject({ loader: "loadImage", typed: "ca" });
    // `  img = await loadImage("` は 25 文字。中身は `cat.png` の 7 文字。
    expect(context?.start).toBe(25);
    expect(context?.end).toBe(32);
  });

  it("閉じていない文字列は、カーソルまでを中身とする", () => {
    // 行末までを中身と見なすと、候補を選んだ拍子に後ろのコードを消す。
    expect(contextAt('loadImage("ca|);')).toMatchObject({
      start: 11,
      end: 13,
      typed: "ca",
    });
    expect(contextAt('loadImage("ca|')).toMatchObject({ end: 13 });
  });

  it("後ろにある別の文字列の開きを、閉じの引用符と取り違えない", () => {
    // 閉じを欠いた行。次の `"` までを中身と見なすと、間の `, 0); text(` を消す。
    expect(contextAt('loadImage("ca|, 0); text("hi")')).toMatchObject({
      typed: "ca",
      end: 13,
    });
    // 閉じている行では、後ろに別の文字列があっても閉じの引用符まで読む。
    expect(contextAt('loadImage("ca|t.png"); text("hi")')).toMatchObject({
      typed: "ca",
      end: 18,
    });
  });

  it("中身の区切りは引用符の種類ごとに見る", () => {
    // `'` は `"` の文字列を閉じない。
    expect(contextAt(`loadImage("it's|.png")`)).toMatchObject({
      typed: "it's",
      end: 19,
    });
    // エスケープした引用符も閉じない。
    expect(contextAt('loadImage("a\\"b|")')).toMatchObject({ typed: 'a\\"b' });
  });

  it("関数名と括弧・引用符の間の空白は挟んでよい", () => {
    expect(contextAt('loadImage ( "|")')?.loader).toBe("loadImage");
  });

  it("instance mode の呼び方 (p.loadImage) でも出す", () => {
    expect(contextAt('p.loadImage("|")')?.loader).toBe("loadImage");
    expect(contextAt('this.loadSound("|")')?.loader).toBe("loadSound");
  });

  it("同じ行の手前にある閉じた文字列やコメントに惑わされない", () => {
    expect(contextAt('text("a", 0, 0); loadImage("|")')?.loader).toBe(
      "loadImage"
    );
    expect(contextAt('/* 絵 */ loadImage("|")')?.loader).toBe("loadImage");
    // 文字列の中の `//` はコメントではない。
    expect(contextAt('loadImage("https://|")')?.typed).toBe("https://");
  });

  it("文字列の外では出さない", () => {
    expect(contextAt("loadImage(|)")).toBeNull();
    expect(contextAt("loadImage|")).toBeNull();
    expect(contextAt("|")).toBeNull();
  });

  it("文字列を閉じた後では出さない", () => {
    // 閉じの引用符を打ったときも起動の文字として呼ばれる。
    expect(contextAt('loadImage("cat.png"|)')).toBeNull();
    expect(contextAt('loadImage("cat.png")|')).toBeNull();
  });

  it("2 つ目以降の引数では出さない", () => {
    expect(contextAt('loadImage("cat.png", "|")')).toBeNull();
    expect(contextAt('loadFont("font.ttf", "|")')).toBeNull();
  });

  it("読み込み関数でない呼び出しでは出さない", () => {
    expect(contextAt('text("|", 0, 0)')).toBeNull();
    expect(contextAt('console.log("|")')).toBeNull();
    // 名前の一部が一致するだけのもの。
    expect(contextAt('myloadImage("|")')).toBeNull();
    expect(contextAt('loadImages("|")')).toBeNull();
    // オブジェクトが生まれつき持つ名前を、表にあるものと取り違えない。
    expect(contextAt('toString("|")')).toBeNull();
    expect(contextAt('constructor("|")')).toBeNull();
  });

  it("呼び出しの引数でない文字列では出さない", () => {
    expect(contextAt('const name = "|";')).toBeNull();
    // 読み込み関数の引数の中でも、別の呼び出しの引数なら出さない。
    expect(contextAt('loadImage(pick("|"))')).toBeNull();
  });

  it("別の文字列の中に書かれた呼び出しを、本物と取り違えない", () => {
    expect(contextAt(`text("loadImage('|")`)).toBeNull();
  });

  it("コメントの中では出さない", () => {
    expect(contextAt('// loadImage("|")')).toBeNull();
    expect(contextAt('noLoop(); // loadImage("|")')).toBeNull();
    expect(contextAt('/* loadImage("|") */')).toBeNull();
  });

  it("式を挟んだテンプレートでは出さない", () => {
    // 名前そのものではなく組み立てた値。丸ごと置き換える候補は合わない。
    expect(contextAt("loadImage(`${dir}/|`)")).toBeNull();
    expect(contextAt("loadImage(`${di|")).toBeNull();
    // 式の無いテンプレートはただの文字列。
    expect(contextAt("loadImage(`ca|`)")).toMatchObject({ typed: "ca" });
  });
});

describe("loadableNames", () => {
  it("アセットを MIME で絞る", () => {
    expect(names("loadImage", MIXED)).toEqual(["cat.png"]);
    expect(names("createImg", MIXED)).toEqual(["cat.png"]);
    expect(names("loadSound", MIXED)).toEqual(["beep.wav"]);
    expect(names("createAudio", MIXED)).toEqual(["beep.wav"]);
    expect(names("loadModel", MIXED)).toEqual(["cube.obj"]);
    expect(names("loadFont", MIXED)).toEqual(["font.ttf"]);
  });

  it("データを読む関数には JSON・CSV・テキストを出す", () => {
    const data = ["data.json", "notes.txt", "table.csv"];
    expect(names("loadJSON", MIXED)).toEqual(data);
    expect(names("loadTable", MIXED)).toEqual(data);
    expect(names("loadStrings", MIXED)).toEqual(data);
  });

  it("形式を問わない関数には全部出す", () => {
    expect(names("loadBytes", MIXED)).toEqual([
      "beep.wav",
      "cat.png",
      "cube.obj",
      "data.json",
      "font.ttf",
      "notes.txt",
      "table.csv",
    ]);
  });

  it("loadModel には p5 が読める形式 (OBJ と STL) だけを出す", () => {
    // glTF も 3D モデルで allowlist にあるが、p5 の `loadModel` は読めない。
    // 候補に出すと、選んだものが実行時に静かに失敗する。
    const models = project(
      {
        "cube.obj": entry("model/obj"),
        "part.stl": entry("model/stl", "d"),
        "scene.glb": entry("model/gltf-binary", "b"),
        "scene.gltf": entry("model/gltf+json", "c"),
      },
      // テキストの STL は、タブのファイルとしても作品に入る。
      ["sketch.js", "mesh.stl"]
    );
    expect(names("loadModel", models)).toEqual([
      "cube.obj",
      "part.stl",
      "mesh.stl",
    ]);
    // 形式を問わない関数には glTF も出る。
    expect(names("loadBytes", models)).toEqual([
      "cube.obj",
      "part.stl",
      "scene.glb",
      "scene.gltf",
      "mesh.stl",
    ]);
  });

  it("形式の合うアセットが無ければ何も出さない", () => {
    const soundOnly = project({ "beep.wav": entry("audio/wav") });
    expect(names("loadImage", soundOnly)).toEqual([]);
    // アセット向けの形式を持たない関数 (読めるのはタブのファイルだけ)。
    expect(names("loadShader", MIXED)).toEqual([]);
    expect(names("loadXML", MIXED)).toEqual([]);
  });

  it("絞る材料は名前の拡張子ではなく MIME", () => {
    // MIME はアップロード時に決まった値で、名前とは独立している (asset-manifest.ts)。
    const renamed = project({
      "photo.png": entry("image/jpeg"),
      "voice.png": entry("audio/mpeg", "b"),
    });
    expect(names("loadImage", renamed)).toEqual(["photo.png"]);
    expect(names("loadSound", renamed)).toEqual(["voice.png"]);
  });

  it("マニフェストが空・無い作品では何も出さない", () => {
    expect(names("loadImage", project({}))).toEqual([]);
    expect(names("loadImage", project(null))).toEqual([]);
  });

  it("読めないマニフェストからはアセットを出さず、タブのファイルは出す", () => {
    const broken: LoaderProject = {
      fileNames: ["sketch.js", "data.json", ASSET_MANIFEST_FILE],
      manifest: "{ 壊れている",
    };
    expect(names("loadImage", broken)).toEqual([]);
    expect(names("loadJSON", broken)).toEqual(["data.json"]);
  });

  it("タブに並ぶファイルは拡張子で絞る", () => {
    const files = project(null, [
      "index.html",
      "style.css",
      "sketch.js",
      "data.json",
      "words.txt",
      "table.tsv",
      "scene.xml",
      "blur.frag",
      "blur.vert",
    ]);
    expect(names("loadJSON", files)).toEqual(["data.json", "words.txt"]);
    expect(names("loadTable", files)).toEqual([
      "data.json",
      "words.txt",
      "table.tsv",
    ]);
    expect(names("loadXML", files)).toEqual(["scene.xml"]);
    expect(names("loadShader", files)).toEqual(["blur.frag", "blur.vert"]);
    // コードのファイルはどの読み込み関数にも出さない。
    expect(names("loadImage", files)).toEqual([]);
    expect(names("loadBytes", files)).toEqual(["data.json", "words.txt"]);
  });

  it("拡張子の大文字小文字を区別しない", () => {
    const files = project(null, ["sketch.js", "Blur.FRAG", "Scene.XML"]);
    expect(names("loadShader", files)).toEqual(["Blur.FRAG"]);
    expect(names("loadXML", files)).toEqual(["Scene.XML"]);
  });

  it("assets.json 自身は候補に出さない", () => {
    // 機械が書くファイルで、スケッチが読む相手ではない。
    expect(names("loadJSON", project({}))).toEqual([]);
  });

  it("アセットを先に名前順で、タブのファイルを後にタブの並び順で出す", () => {
    const both = project(
      {
        "zebra.json": entry("application/json"),
        "apple.json": entry("application/json", "b"),
      },
      ["sketch.js", "words.txt", "config.json"]
    );
    expect(loadableNames("loadJSON", both)).toEqual([
      { name: "apple.json", mime: "application/json" },
      { name: "zebra.json", mime: "application/json" },
      { name: "words.txt", mime: null },
      { name: "config.json", mime: null },
    ]);
  });

  it("アセットとファイルで同じ名前は 1 度だけ出す", () => {
    // 保存では断られる形 (`manifestNameConflicts`) だが、編集中には作れる。
    const clash = project({ "data.json": entry("application/json") }, [
      "sketch.js",
      "data.json",
    ]);
    expect(names("loadJSON", clash)).toEqual(["data.json"]);
  });
});

describe("読み込み関数と形式の対応", () => {
  it("allowlist のどの形式も、形式を絞る関数のどれかが読める (glTF を除く)", () => {
    // allowlist に形式を足したのに対応を足し忘れると、そのアセットは
    // どこにも候補として出ない。`loadBytes` は何でも読むので数えない。
    //
    // glTF だけは**読む関数が p5 に無い** (`loadModel` は OBJ と STL だけ) ので、
    // 例外として名指しし、どの関数にも出ないことの方を固定する。
    const unreadable: readonly AssetMime[] = [
      "model/gltf+json",
      "model/gltf-binary",
    ];
    const specific = LOADER_NAMES.filter((loader) => loader !== "loadBytes");
    for (const mime of Object.keys(ASSET_TYPES) as AssetMime[]) {
      const readers = specific.filter((loader) =>
        loaderAcceptsMime(loader, mime)
      );
      if (unreadable.includes(mime)) expect(readers, mime).toEqual([]);
      else expect(readers, mime).not.toEqual([]);
    }
  });

  it("形式を問わない関数は allowlist の全部を読める", () => {
    for (const mime of Object.keys(ASSET_TYPES) as AssetMime[]) {
      expect(loaderAcceptsMime("loadBytes", mime), mime).toBe(true);
    }
  });

  it("形式の群をまたいでは読めない", () => {
    expect(loaderAcceptsMime("loadImage", "audio/wav")).toBe(false);
    expect(loaderAcceptsMime("loadSound", "image/png")).toBe(false);
    expect(loaderAcceptsMime("loadModel", "application/json")).toBe(false);
    // 同じ 3D モデルの群の中でも、読めるのは OBJ と STL だけ。
    expect(loaderAcceptsMime("loadModel", "model/obj")).toBe(true);
    expect(loaderAcceptsMime("loadModel", "model/stl")).toBe(true);
    expect(loaderAcceptsMime("loadModel", "model/gltf+json")).toBe(false);
    expect(loaderAcceptsMime("loadModel", "model/gltf-binary")).toBe(false);
    expect(loaderAcceptsMime("loadJSON", "model/gltf+json")).toBe(false);
    expect(loaderAcceptsMime("loadFont", "text/plain")).toBe(false);
  });
});

describe("escapeForStringLiteral", () => {
  it("ふつうの名前はそのまま", () => {
    expect(escapeForStringLiteral("cat-2.png", '"')).toBe("cat-2.png");
  });

  it("開いている引用符と同じ文字だけを潰す", () => {
    // そのまま入れると文字列がそこで閉じる。
    expect(escapeForStringLiteral("it's.png", "'")).toBe("it\\'s.png");
    expect(escapeForStringLiteral("it's.png", '"')).toBe("it's.png");
    expect(escapeForStringLiteral('say "hi".txt', '"')).toBe(
      'say \\"hi\\".txt'
    );
  });

  it("テンプレートでは式の始まりも潰す", () => {
    expect(escapeForStringLiteral("a`b${c}.txt", "`")).toBe("a\\`b\\${c}.txt");
    // 他の引用符の中では `${` はただの文字。
    expect(escapeForStringLiteral("${c}.txt", '"')).toBe("${c}.txt");
  });
});
