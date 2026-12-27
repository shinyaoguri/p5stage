import { describe, expect, it } from "vitest";

import {
  FILES_PATH,
  RUNNER_PATH,
  SERVICE_WORKER_URL,
  buildEntries,
  fileUrl,
  generationBaseUrl,
  generationKey,
  readEntries,
  readFilePath,
} from "../client/src/sw-protocol";

describe("generationBaseUrl / fileUrl", () => {
  const base = generationBaseUrl("https://preview.example", "r-1", 7);

  it("世代ごとのフォルダは Service Worker の制御範囲 (ランナー) の内側にある", () => {
    expect(base).toBe("https://preview.example/runner/files/r-1/7/");
    expect(new URL(base).pathname.startsWith(RUNNER_PATH)).toBe(true);
    expect(SERVICE_WORKER_URL.startsWith(RUNNER_PATH)).toBe(true);
  });

  it("ブラウザが相対参照を解決した結果と同じ URL にする", () => {
    for (const name of ["sketch.js", "my sketch.js", "スケッチ.js", "a+b.js"]) {
      expect(fileUrl(base, name)).toBe(new URL(name, base).href);
    }
  });

  it("# ? % は区切りではなく名前の一部として扱う", () => {
    expect(fileUrl(base, "a#b.js")).toBe(`${base}a%23b.js`);
    expect(fileUrl(base, "a?b.js")).toBe(`${base}a%3Fb.js`);
    expect(fileUrl(base, "100%.js")).toBe(`${base}100%25.js`);
  });
});

describe("readFilePath", () => {
  const base = generationBaseUrl("https://preview.example", "r-1", 7);

  it("置いた URL から、世代の鍵と元のファイル名を読み戻せる", () => {
    for (const name of [
      "sketch.js",
      "a#b.js",
      "a?b.js",
      "100%.js",
      "my sketch.js",
      "スケッチ.js",
    ]) {
      expect(readFilePath(new URL(fileUrl(base, name)).pathname)).toEqual({
        key: generationKey("r-1", 7),
        name,
      });
    }
  });

  it("ファイルを配るパスの外や、形の崩れたパスは読まない", () => {
    expect(readFilePath("/runner/")).toBeNull();
    expect(readFilePath("/runner/sw.js")).toBeNull();
    expect(readFilePath(`${FILES_PATH}r-1/7/`)).toBeNull();
    expect(readFilePath(`${FILES_PATH}r-1/`)).toBeNull();
    expect(readFilePath(`${FILES_PATH}/7/a.js`)).toBeNull();
    expect(readFilePath(`${FILES_PATH}r-1/7/%E0%A4%A.js`)).toBeNull();
  });
});

describe("buildEntries / readEntries", () => {
  it("ファイルは中身と MIME で、アセットは配信先への転送で答える", () => {
    const entries = new Map(
      buildEntries(
        { "index.html": "<html></html>", "util.js": "export {}" },
        { "cat.png": "https://assets.example/cat.png" }
      )
    );
    expect(entries.get("util.js")).toEqual({
      body: "export {}",
      type: "text/javascript",
    });
    expect(entries.get("cat.png")).toEqual({
      redirect: "https://assets.example/cat.png",
    });
  });

  it("手元へ揃えた素材は、転送せずに中身で答える (#835)", () => {
    const cat = new Blob(["cat"], { type: "image/png" });
    const sent = buildEntries(
      {},
      {
        "cat.png": "https://assets.example/cat.png",
        "dog.png": "https://assets.example/dog.png",
      },
      new Map([["cat.png", cat]])
    );
    expect(readEntries(sent)).toEqual(
      new Map<string, unknown>([
        ["cat.png", { body: cat, type: "image/png" }],
        ["dog.png", { redirect: "https://assets.example/dog.png" }],
      ])
    );
  });

  it("同じ名前ならファイルがアセットに勝つ", () => {
    const entries = new Map(
      buildEntries(
        { "data.json": "{}" },
        { "data.json": "https://assets.example/data.json" }
      )
    );
    expect(entries.get("data.json")).toEqual({
      body: "{}",
      type: "application/json",
    });
  });

  it("作った一覧は postMessage を通った後もそのまま読める", () => {
    const built = buildEntries(
      { "a.js": "1" },
      { "b.png": "https://assets.example/b.png" }
    );
    expect(readEntries(structuredClone(built))).toEqual(new Map(built));
  });

  it("形の崩れた一覧と、http(s) 以外への転送は受け取らない", () => {
    expect(readEntries("x")).toBeNull();
    expect(readEntries([["a.js"]])).toBeNull();
    expect(readEntries([[1, { body: "", type: "text/plain" }]])).toBeNull();
    expect(readEntries([["a.js", { body: 1, type: "text/plain" }]])).toBeNull();
    expect(
      readEntries([["a.js", { redirect: "javascript:alert(1)" }]])
    ).toBeNull();
  });
});
