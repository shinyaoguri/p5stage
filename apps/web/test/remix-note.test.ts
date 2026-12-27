/** 派生の「何を変えたか」(#1386 / ADR 0146)。整え方と、変えたときだけ送ること。 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  normalizeRemixNote,
  parseSketchPatch,
  REMIX_NOTE_MAX_LENGTH,
} from "../src/lib/sketches/sketch";
import { saveSketchInfo } from "../src/scripts/sketch/save-sketch-info";
import type { SketchInfo } from "../src/scripts/sketch/sketch-info";

describe("normalizeRemixNote", () => {
  it("1 行に整え、null と空白だけは空にする", () => {
    expect(normalizeRemixNote("  色を\n 青に ", "ja")).toBe("色を 青に");
    expect(normalizeRemixNote(null, "ja")).toBe("");
    expect(normalizeRemixNote(" \n ", "ja")).toBe("");
  });

  it("上限を超える長さと、文字列でない値を断る", () => {
    const longest = "あ".repeat(REMIX_NOTE_MAX_LENGTH);
    expect(normalizeRemixNote(longest, "ja")).toBe(longest);
    expect(() => normalizeRemixNote(`${longest}あ`, "ja")).toThrow("40 文字");
    expect(() => normalizeRemixNote(`${longest}a`, "en")).toThrow(
      "40 characters"
    );
    expect(() => normalizeRemixNote(1, "ja")).toThrow();
  });

  it("更新の本文から読む。キーが無ければ触らない", () => {
    expect(parseSketchPatch({ remixNote: " 色 " })).toEqual({
      remixNote: "色",
    });
    expect(parseSketchPatch({ title: "波" })).toEqual({ title: "波" });
  });
});

describe("saveSketchInfo", () => {
  const BASE: SketchInfo = {
    description: "",
    tags: [],
    aiInvolvement: null,
    remixNote: "色を青に",
  };
  const bodies: Record<string, unknown>[] = [];

  beforeEach(() => {
    bodies.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(init?.body as string) as (typeof bodies)[0]);
        return Promise.resolve(Response.json({ sketch: {} }));
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("変えたときだけ載せ、派生でない作品 (null) では載せない", async () => {
    await saveSketchInfo("SKETCH0000000000", BASE, BASE);
    await saveSketchInfo("SKETCH0000000000", { ...BASE, remixNote: "" }, BASE);
    const original = { ...BASE, remixNote: null };
    await saveSketchInfo("SKETCH0000000000", original, original);
    expect(bodies.map((body) => body.remixNote)).toEqual([
      undefined,
      "",
      undefined,
    ]);
  });
});
