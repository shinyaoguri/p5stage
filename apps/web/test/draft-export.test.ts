/** 閉じた Beta で、残った下書きを取り出す (#1236)。 */

import { describe, expect, it } from "vitest";

import { draftEntries, listDrafts } from "../src/scripts/draft/draft-export";
import type { Store } from "../src/scripts/storage/idb-store";

const draft = (savedAt: number, title: string | null = "同じ名前") => ({
  files: { "index.html": "<p>", "sketch.js": `// ${savedAt}` },
  activeFile: "sketch.js",
  savedAt,
  sketchId: null,
  baseRevision: null,
  title,
});
const store = (entries: () => Promise<[string, unknown][]>) =>
  ({ entries }) as Store<unknown>;

describe("下書きの取り出し", () => {
  it("今の形も古い形も新しい順に読み、壊れた分は数だけを返す", async () => {
    const { drafts, unreadable } = await listDrafts(
      store(async () => [
        ["sketch:abc", draft(1)],
        ["new:n-1", draft(3)],
        ["current", draft(2)],
        ["new:broken", { files: 1 }],
        ["unrelated", draft(9)],
      ])
    );
    expect(drafts.map(({ id }) => id)).toEqual([
      "new-n-1",
      "current",
      "sketch-abc",
    ]);
    expect(unreadable).toBe(1);
  });

  it("読めないときは「無い」にせず投げる", async () => {
    await expect(
      listDrafts(store(() => Promise.reject(new Error("blocked"))))
    ).rejects.toThrow("blocked");
  });

  it("同じ名前の下書きもフォルダが分かれ、中身がそのまま入る", async () => {
    const { drafts } = await listDrafts(
      store(async () => [
        ["sketch:a", draft(1)],
        ["sketch:b", draft(2)],
        ["new:c", draft(3, null)],
      ])
    );
    const entries = draftEntries(drafts);
    expect(entries).toHaveLength(6);
    expect(new Set(entries.map(({ name }) => name)).size).toBe(6);
    const found = entries.find(
      ({ name }) => name === "p5stage-beta/同じ名前 (sketch-a)/sketch.js"
    );
    expect(
      found?.kind === "deflate" && new TextDecoder().decode(found.data)
    ).toBe("// 1");
  });
});
