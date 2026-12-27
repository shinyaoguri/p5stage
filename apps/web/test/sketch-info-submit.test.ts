/**
 * 作品の情報の自動保存 (説明・タグ・AI の関与・何を変えたか) が送るもの (#1461 / ADR 1461)。
 *
 * ライセンスは送らない — すべての作品が CC BY 4.0 で、作品の情報から変えるものではない
 * (ADR 0098)。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changedSketchInfo,
  saveSketchInfo,
} from "../src/scripts/sketch/save-sketch-info";
import type { SketchInfo } from "../src/scripts/sketch/sketch-info";

const INFO: SketchInfo = {
  description: "説明",
  tags: ["generative"],
  aiInvolvement: "assisted",
  remixNote: "色を青に",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("changedSketchInfo", () => {
  it("変えたものだけを選ぶ", () => {
    expect(changedSketchInfo({ ...INFO, tags: ["generative"] }, INFO)).toBe(
      null
    );
    expect(changedSketchInfo({ ...INFO, description: "" }, INFO)).toEqual({
      description: "",
    });
    expect(changedSketchInfo({ ...INFO, tags: [] }, INFO)).toEqual({
      tags: [],
    });
    // 未申告へ戻すのも変更。
    expect(changedSketchInfo({ ...INFO, aiInvolvement: null }, INFO)).toEqual({
      aiInvolvement: null,
    });
    expect(changedSketchInfo({ ...INFO, remixNote: "" }, INFO)).toEqual({
      remixNote: "",
    });
  });

  it("派生でない作品では、何を変えたかを送らない", () => {
    const original = { ...INFO, remixNote: null };
    expect(
      changedSketchInfo({ ...original, description: "新" }, original)
    ).toEqual({ description: "新" });
  });
});

describe("saveSketchInfo", () => {
  it("メタデータの PATCH 1 本で送る", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      () => Promise.resolve(Response.json({ sketch: {} }))
    );
    vi.stubGlobal("fetch", fetch);
    expect(await saveSketchInfo("SKETCH0000000000", { tags: ["a"] })).toEqual({
      ok: true,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/sketches/SKETCH0000000000");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(init?.body as string)).toEqual({ tags: ["a"] });
  });
});
