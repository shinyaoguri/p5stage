/**
 * index.html の `src` / `href` に出す補完の読み取り (Issue #220)。
 *
 * 候補が実際にリストへ出るかは E2E (e2e/completion.spec.ts) が見る。ここで固定するのは
 * ブラウザを立てずに確かめられる 2 つの境界 (読み込み関数の補完と同じ分け方)。
 *
 * - **どこで出すか**。関係の無い属性 (`title="` など) に出ると、打つたびに邪魔になる
 * - **何を出すか**。要素が読めない形式 (`<img src="` に `sketch.js`) や、実行環境が
 *   名前として解決できない形を出すと、選んだものが実行時に静かに読めない
 */

import {
  ASSET_MANIFEST_FILE,
  serializeAssetManifest,
  type AssetEntry,
  type AssetMime,
} from "@p5stage/shared";
import { describe, expect, it } from "vitest";

import {
  HTML_REFERENCE_TARGETS,
  htmlReferenceContext,
  htmlReferenceNames,
  type HtmlReferenceTarget,
} from "../src/scripts/editor/html-reference-completion";
import type { LoaderProject } from "../src/scripts/editor/loader-completion";

/** カーソルの位置を `|` で書いた 1 行から、文脈を判定する。 */
function contextAt(line: string) {
  const cursor = line.indexOf("|");
  if (cursor === -1) throw new Error("カーソル (|) がありません");
  return htmlReferenceContext(line.slice(0, cursor), line.slice(cursor + 1));
}

function entry(mime: AssetMime): AssetEntry {
  return { sha256: "a".repeat(64), size: 1024, mime };
}

/** 形式ごとに 1 つずつのアセットと、既定の 3 ファイルを持つ作品。 */
const MIXED: LoaderProject = {
  fileNames: [
    "index.html",
    "style.css",
    "sketch.js",
    "helper.mjs",
    "theme.css",
    ASSET_MANIFEST_FILE,
  ],
  manifest: serializeAssetManifest({
    version: 1,
    assets: {
      "beep.wav": entry("audio/wav"),
      "cat.png": entry("image/png"),
      "cube.obj": entry("model/obj"),
      "data.json": entry("application/json"),
      "font.ttf": entry("font/ttf"),
    },
  }),
};

function names(target: HtmlReferenceTarget, from = MIXED, quote = '"') {
  return htmlReferenceNames(target, quote as '"' | "'", from).map(
    (candidate) => candidate.name
  );
}

describe("htmlReferenceContext", () => {
  it("開いたばかりの値は、空の中身として読む", () => {
    expect(contextAt('<script src="|')).toEqual({
      target: "script[src]",
      quote: '"',
      start: 13,
      end: 13,
      typed: "",
    });
  });

  it("閉じの引用符の手前までを中身とし、その後ろは残す", () => {
    // 名前の途中で選び直したときに後ろが残ると `cat.png.png` になる。
    expect(contextAt('  <img alt="x" src="ca|t.png" />')).toMatchObject({
      target: "img[src]",
      typed: "ca",
      start: 20,
      end: 27,
    });
  });

  it.each([
    ["<SCRIPT SRC='|", "script[src]", "大文字・単引用符"],
    ['<link rel="stylesheet" href="|', "link[href]", "前に別の属性"],
    ['<audio controls src="|', "audio[src]", "値の無い属性を挟む"],
    ['<video src = "|', "video[src]", "= の前後の空白"],
    ['<source src="|', "source[src]", "source"],
    ['<p>見出し</p><img src="|', "img[src]", "同じ行の前に別のタグ"],
    ['<img src="a.png"><img src="|', "img[src]", "2 つ目のタグ"],
  ])("%s → %s (%s)", (line, target) => {
    expect(contextAt(line)?.target).toBe(target);
  });

  it.each([
    ['<script type="|', "表に無い属性"],
    ['<p title="|', "表に無い要素"],
    ['<a href="|', "a[href] は表に無い (読み込まない)"],
    ["<script src=|", "引用符の無い値"],
    ['<img src="a.png" |', "閉じた値の後ろ"],
    ['<img src="a.png">|', "タグの外"],
    ['img src="|', "タグでない"],
    ['<!-- <img src="|', "閉じていないコメントの中"],
    ['<img data-src="|', "名前の一部が一致するだけの属性"],
    ["|", "空行"],
  ])("%s → null (%s)", (line) => {
    expect(contextAt(line)).toBeNull();
  });

  it("閉じたコメントの後ろなら読む", () => {
    expect(contextAt('<!-- x --><img src="|')?.target).toBe("img[src]");
  });
});

describe("htmlReferenceNames", () => {
  it("script[src] には JavaScript のファイルだけ", () => {
    expect(names("script[src]")).toEqual(["sketch.js", "helper.mjs"]);
  });

  it("link[href] には CSS のファイルだけ", () => {
    expect(names("link[href]")).toEqual(["style.css", "theme.css"]);
  });

  it("img[src] には画像のアセットだけ", () => {
    expect(names("img[src]")).toEqual(["cat.png"]);
  });

  it("audio[src] には音声のアセットだけ", () => {
    expect(names("audio[src]")).toEqual(["beep.wav"]);
  });

  it("source[src] には音声 (と動画) のアセット", () => {
    expect(names("source[src]")).toEqual(["beep.wav"]);
  });

  it("実行環境が名前として解決できない形は出さない", () => {
    // 実行環境は `src="…"` を引用符で区切り、`?` と `#` から後ろを
    // クエリ・フラグメントとして落とし、`名前:` で始まる値を外の URL として扱う
    // (apps/preview/client/src/build-html.ts)。
    const tricky: LoaderProject = {
      fileNames: ['a"b.js', "c'd.js", "e?f.js", "g#h.js", "x:y.js", "ok.js"],
      manifest: null,
    };
    expect(names("script[src]", tricky, '"')).toEqual(["c'd.js", "ok.js"]);
    expect(names("script[src]", tricky, "'")).toEqual(['a"b.js', "ok.js"]);
  });

  it("表のどの行も、何かしらの形式を受ける (video は allowlist に動画が無いので空)", () => {
    // allowlist に動画を足したら video[src] にも出るようになる。そのときはここを直す。
    const everything: LoaderProject = {
      fileNames: ["a.js", "b.css"],
      manifest: serializeAssetManifest({
        version: 1,
        assets: {
          "c.png": entry("image/png"),
          "d.mp3": entry("audio/mpeg"),
        },
      }),
    };
    const empty = HTML_REFERENCE_TARGETS.filter(
      (target) => names(target, everything).length === 0
    );
    expect(empty).toEqual(["video[src]"]);
  });
});
