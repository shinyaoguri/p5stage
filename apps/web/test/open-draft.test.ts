import { describe, expect, it } from "vitest";

import type { DraftSlot, SketchDraft } from "../src/scripts/draft/draft";
import {
  openNewDraft,
  type OpenNewDraftDeps,
} from "../src/scripts/draft/open-draft";

const FILES = { "index.html": "<!doctype html>", "sketch.js": "// hi" };

function draft(text: string, savedAt = 1): SketchDraft {
  return {
    files: { ...FILES, "sketch.js": text },
    activeFile: "sketch.js",
    savedAt,
    sketchId: null,
    title: null,
    baseRevision: null,
    derivedFrom: null,
  };
}

/** 置き場と、他のタブが握っている置き場を持つ世界。 */
function world(options: {
  drafts?: Record<string, SketchDraft>;
  heldByOthers?: string[];
}) {
  const drafts = new Map(Object.entries(options.drafts ?? {}));
  const heldByOthers = new Set(options.heldByOthers ?? []);
  const mine: string[] = [];
  const copies: { from: SketchDraft; to: DraftSlot }[] = [];
  let next = 0;
  const deps: OpenNewDraftDeps = {
    async hold(key) {
      if (heldByOthers.has(key)) return false;
      mine.push(key);
      return true;
    },
    async held() {
      return new Set([...heldByOthers, ...mine]);
    },
    async load(slot) {
      return "newId" in slot ? (drafts.get(slot.newId) ?? null) : null;
    },
    async findLatest(held) {
      let latest: { newId: string; draft: SketchDraft } | null = null;
      for (const [newId, value] of drafts) {
        if (held.has(`new:${newId}`)) continue;
        if (latest === null || value.savedAt > latest.draft.savedAt) {
          latest = { newId, draft: value };
        }
      }
      return latest;
    },
    async copy(from, to) {
      copies.push({ from, to });
    },
    createId() {
      next += 1;
      return `fresh-${next}`;
    },
  };
  return { deps, mine, copies, heldByOthers };
}

describe("保存前の新規を開く置き場 (ADR 0113)", () => {
  it("`?draft=<ID>` は、空いていればその置き場の中身で開く (読み直し)", async () => {
    const w = world({ drafts: { A: draft("// A") } });
    const opened = await openNewDraft({ kind: "draft", newId: "A" }, w.deps);

    expect(opened.newId).toBe("A");
    expect(opened.draft?.files["sketch.js"]).toBe("// A");
    expect(w.mine).toEqual(["new:A"]);
  });

  it("`?draft=<ID>` が他のタブに握られていれば、中身を写した新しい置き場で開く (タブの複製)", async () => {
    const w = world({ drafts: { A: draft("// A") }, heldByOthers: ["new:A"] });
    const opened = await openNewDraft({ kind: "draft", newId: "A" }, w.deps);

    expect(opened.newId).toBe("fresh-1");
    expect(opened.draft?.files["sketch.js"]).toBe("// A");
    expect(w.mine).toEqual(["new:fresh-1"]);
    expect(w.copies).toEqual([
      { from: draft("// A"), to: { newId: "fresh-1" } },
    ]);
  });

  it("`?draft=<ID>` に中身が無ければ、その置き場のまま空で開く", async () => {
    const w = world({});
    const opened = await openNewDraft({ kind: "draft", newId: "gone" }, w.deps);
    expect(opened).toEqual({ newId: "gone", draft: null });
  });

  it("`?new` は取り残しがあっても戻さず、新しい置き場で始める", async () => {
    const w = world({ drafts: { A: draft("// A") } });
    const opened = await openNewDraft({ kind: "fresh" }, w.deps);
    expect(opened).toEqual({ newId: "fresh-1", draft: null });
  });

  it("何も付けない `/edit` は、どのタブにも開かれていない新規のうち最新を戻す", async () => {
    const w = world({
      drafts: {
        old: draft("// old", 1),
        open: draft("// open", 9),
        latest: draft("// latest", 5),
      },
      heldByOthers: ["new:open"],
    });
    const opened = await openNewDraft({ kind: "latest" }, w.deps);

    expect(opened.newId).toBe("latest");
    expect(opened.draft?.files["sketch.js"]).toBe("// latest");
    expect(w.mine).toEqual(["new:latest"]);
  });

  it("何も付けない `/edit` で取り残しが無ければ、まっさらで始める", async () => {
    const w = world({
      drafts: { open: draft("// open") },
      heldByOthers: ["new:open"],
    });
    expect(await openNewDraft({ kind: "latest" }, w.deps)).toEqual({
      newId: "fresh-1",
      draft: null,
    });
  });

  it("調べてから握るまでに別のタブに取られたら、次の候補を探す", async () => {
    const w = world({
      drafts: { first: draft("// first", 9), second: draft("// second", 5) },
    });
    // 最初の候補を握ろうとした瞬間に、別のタブが先に握る。
    const hold = w.deps.hold;
    w.deps.hold = async (key) => {
      if (key === "new:first") {
        w.heldByOthers.add(key);
        return false;
      }
      return hold(key);
    };

    const opened = await openNewDraft({ kind: "latest" }, w.deps);
    expect(opened.newId).toBe("second");
  });
});
