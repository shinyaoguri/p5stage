/**
 * 作品の情報の「保存」(説明・タグ・AI の関与)。
 *
 * ライセンスは送らない — すべての作品が CC BY 4.0 で、作品の情報から変えるものではない
 * (ADR 0098)。通信は fetch の差し替えで実物の関数 (`saveSketchInfo`) を通し、送った先を見る。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { saveSketchInfo } from "../src/scripts/sketch/save-sketch-info";
import {
  submitSketchInfo,
  type SketchInfo,
} from "../src/scripts/sketch/sketch-info";

const SKETCH_ID = "SKETCH0000000000";
const INFO: SketchInfo = {
  description: "説明",
  tags: ["generative"],
  aiInvolvement: null,
  remixNote: null,
};

interface Call {
  readonly method: string;
  readonly url: string;
}

/** 応答を順に返す fetch に差し替え、送った順を記録する。 */
function stubFetch(responses: (() => Response)[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url });
      const next = responses.shift();
      if (next === undefined) throw new Error(`想定外の送信: ${url}`);
      return next();
    })
  );
  return calls;
}

/** エディタ (`edit.astro`) と同じ形で「保存」へつなぐ。 */
const senders = {
  onSave: (info: SketchInfo, previous: SketchInfo) =>
    saveSketchInfo(SKETCH_ID, info, previous),
};

const INFO_PATCH: Call = { method: "PATCH", url: `/api/sketches/${SKETCH_ID}` };

describe("submitSketchInfo (作品の情報の「保存」)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("説明とタグをメタデータの PATCH 1 本で送り、ライセンスのエンドポイントには触れない", async () => {
    const calls = stubFetch([
      () => Response.json({ sketch: { id: SKETCH_ID } }),
    ]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO },
      senders
    );

    expect(calls).toEqual([INFO_PATCH]);
    expect(result).toEqual({ ok: true });
  });

  it("断られたら理由を返す", async () => {
    stubFetch([
      () => Response.json({ message: "タグは 5 個までです" }, { status: 400 }),
    ]);

    const result = await submitSketchInfo(
      { info: INFO, previous: INFO },
      senders
    );

    expect(result).toEqual({ ok: false, message: "タグは 5 個までです" });
  });
});
