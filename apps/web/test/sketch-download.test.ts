/**
 * エディタの「ZIP でダウンロード」(#1170)。事前確認で失敗を知らせ、成功なら未保存の変更と
 * Gist にだけあるファイルについて知らせてから、固定した版の URL を保存させる。
 */

import { describe, expect, it } from "vitest";

import {
  UNSAVED_NOTICE,
  LIST_INCOMPLETE_NOTICE,
  downloadNotices,
  downloadSketchArchive,
  type SketchDownloadOptions,
} from "../src/scripts/sketch/sketch-download";

const READY = {
  revision: "a".repeat(40),
  fileName: "ねこ.zip",
  url: `/api/sketches/sk-1/archive/${"a".repeat(40)}`,
};

function run(
  overrides: Partial<SketchDownloadOptions> & {
    readonly respond?: () => Promise<Response>;
  }
) {
  const notices: [string, string][] = [];
  const saved: [string, string][] = [];
  const requested: string[] = [];
  const done = downloadSketchArchive({
    sketchId: () => "sk-1",
    hasUnsavedChanges: () => false,
    omittedNames: () => [],
    fileListIncomplete: () => false,
    notify: (message, type) => notices.push([type, message]),
    save: (url, name) => saved.push([url, name]),
    fetch: (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return (overrides.respond ?? (async () => Response.json(READY)))();
    }) as typeof fetch,
    ...overrides,
  });
  return { done, notices, saved, requested };
}

describe("downloadNotices", () => {
  it("未保存の変更と、Gist にだけあるファイルを知らせる", () => {
    expect(
      downloadNotices({ unsaved: false, omitted: [], listIncomplete: false })
    ).toEqual([]);
    expect(
      downloadNotices({ unsaved: false, omitted: [], listIncomplete: true })
    ).toEqual([LIST_INCOMPLETE_NOTICE]);
    expect(
      downloadNotices({
        unsaved: true,
        omitted: ["big.csv", "huge.json"],
        listIncomplete: false,
      })
    ).toEqual([
      UNSAVED_NOTICE,
      "Gist にだけあるファイル (大きすぎるか、テキストでないもの) は含みません: big.csv, huge.json",
    ]);
  });
});

describe("downloadSketchArchive", () => {
  it("事前確認の URL とファイル名で保存させる", async () => {
    const r = run({});
    await r.done;
    expect(r.requested).toEqual(["/api/sketches/sk-1/archive"]);
    expect(r.saved).toEqual([[READY.url, READY.fileName]]);
    expect(r.notices).toEqual([]);
  });

  it("未保存の変更があれば、最後に保存した版をダウンロードすると知らせてから保存させる", async () => {
    const r = run({ hasUnsavedChanges: () => true });
    await r.done;
    expect(r.notices).toEqual([["info", UNSAVED_NOTICE]]);
    expect(r.saved).toHaveLength(1);
  });

  it("事前確認が断ったら、その理由を知らせて保存させない", async () => {
    const r = run({
      hasUnsavedChanges: () => true,
      respond: async () =>
        Response.json(
          {
            error: "not_saved",
            message: "まだ保存していない作品はダウンロードできません",
          },
          { status: 409 }
        ),
    });
    await r.done;
    expect(r.notices).toEqual([
      ["error", "まだ保存していない作品はダウンロードできません"],
    ]);
    expect(r.saved).toEqual([]);
  });

  it("通信できなければ知らせて終える", async () => {
    const r = run({
      respond: async () => {
        throw new TypeError("offline");
      },
    });
    await r.done;
    expect(r.notices[0]?.[0]).toBe("error");
    expect(r.saved).toEqual([]);
  });

  it("保存したことが無い作品では事前確認もしない", async () => {
    const r = run({ sketchId: () => null });
    await r.done;
    expect(r.requested).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(r.notices[0]?.[0]).toBe("error");
  });

  it("応答の URL が作品の API でなければ保存させない", async () => {
    const r = run({
      respond: async () =>
        Response.json({ ...READY, url: "https://example.com/x.zip" }),
    });
    await r.done;
    expect(r.saved).toEqual([]);
  });
});
