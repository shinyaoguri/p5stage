/**
 * 作品を古い版に戻す (#1555 / ADR 1555)。
 *
 * 約束: 古い版の中身を、押した時点の最新の版を土台にして保存し、区切ってから新しい版を返す。
 * どこかで断られたら、保存も区切りもせずに理由を投げる。
 */

import { afterEach, expect, it, vi } from "vitest";

import {
  RestoreError,
  restoreRevision,
} from "../src/scripts/sketch/restore-revision";

const OLD = "a".repeat(40);
const HEAD = "b".repeat(40);
const NEW = "c".repeat(40);
const FILES = { "index.html": "<!doctype html>", "sketch.js": "\n// 古い" };

/** 呼ばれた順に覚え、断る口があればその応答を返す偽の通信。 */
function serve(refuse: Record<string, Response> = {}) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url.replace("/api/sketches/s1/", "")}`;
    calls.push({
      key,
      body: typeof init.body === "string" ? JSON.parse(init.body) : null,
    });
    const ok: Record<string, () => Response> = {
      [`GET revisions/${OLD}`]: () =>
        Response.json({ revision: OLD, files: FILES }),
      "GET files": () => Response.json({ gist: { revision: HEAD } }),
      "PUT files": () => Response.json({ gist: { revision: NEW } }),
      "POST seal": () => new Response(null, { status: 204 }),
    };
    const answer = refuse[key] ?? ok[key]?.();
    if (answer === undefined) throw new Error(key);
    return Promise.resolve(answer);
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

it("古い版の中身を今の最新の上に保存し、区切ってから新しい版を返す", async () => {
  const calls = serve();
  expect(await restoreRevision("s1", OLD)).toEqual({
    revision: NEW,
    files: FILES,
  });
  expect(calls.slice(2)).toEqual([
    { key: "PUT files", body: { files: FILES, baseRevision: HEAD } },
    { key: "POST seal", body: null },
  ]);
});

it("今は開けない版なら、何も保存しない", async () => {
  const calls = serve({
    [`GET revisions/${OLD}`]: Response.json(
      { error: "revision_unavailable", message: "今はこの版を開けません" },
      { status: 503 }
    ),
  });
  await expect(restoreRevision("s1", OLD)).rejects.toThrow(
    new RestoreError("今はこの版を開けません")
  );
  expect(calls.some((call) => call.key === "PUT files")).toBe(false);
});

it("保存を断られたら、区切らずに理由を伝える", async () => {
  const calls = serve({
    "PUT files": Response.json(
      { error: "conflict", message: "別の場所で保存されました" },
      { status: 409 }
    ),
  });
  await expect(restoreRevision("s1", OLD)).rejects.toThrow(
    new RestoreError("別の場所で保存されました")
  );
  expect(calls.some((call) => call.key === "POST seal")).toBe(false);
});
