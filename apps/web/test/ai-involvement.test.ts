/**
 * 作品への AI の関与の申告 (#458 / ADR 0071)。
 *
 * 約束は次のとおり。
 *
 * - 選べるのは 4 段階と「未申告」(null) だけ。それ以外は更新の入口で断る
 * - Gist のタイトルファイルには、申告したときだけ「作者の申告」と添えた 1 行が入る
 * - 申告だけを変えても `updated_at` は進めない (一覧の並びを動かさない)
 * - エディタは申告を変えたときだけ PATCH に載せる
 *
 * 書き込みは Node 同梱の SQLite (`node:sqlite`) に実際のマイグレーションをすべて当てて、
 * 本物の文を流して確かめる (`deletion-store.test.ts` と同じ形)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { TITLE_FILE_MARKER } from "@p5stage/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AI_INVOLVEMENTS,
  aiInvolvementTitleLine,
  isAiInvolvement,
} from "../src/lib/sketches/ai-involvement";
import {
  buildGistFiles,
  buildTitleFiles,
  titleFileContent,
} from "../src/lib/sketches/gist-payload";
import { parseSketchPatch, SketchInputError } from "../src/lib/sketches/sketch";
import { getSketch, updateSketch } from "../src/lib/sketches/store";
import { saveSketchInfo } from "../src/scripts/sketch/save-sketch-info";
import type { SketchInfo } from "../src/scripts/sketch/sketch-info";

describe("isAiInvolvement", () => {
  it("4 段階だけを受け付ける", () => {
    for (const value of AI_INVOLVEMENTS) {
      expect(isAiInvolvement(value)).toBe(true);
    }
    for (const value of ["", "none", "HUMAN", null, undefined, 1]) {
      expect(isAiInvolvement(value)).toBe(false);
    }
  });
});

describe("parseSketchPatch の aiInvolvement", () => {
  it("段階の値と null (未申告へ戻す) を通す", () => {
    expect(parseSketchPatch({ aiInvolvement: "assisted" })).toEqual({
      aiInvolvement: "assisted",
    });
    expect(parseSketchPatch({ aiInvolvement: null })).toEqual({
      aiInvolvement: null,
    });
  });

  it("選べない値は断る", () => {
    expect(() => parseSketchPatch({ aiInvolvement: "robot" })).toThrow(
      SketchInputError
    );
    expect(() => parseSketchPatch({ aiInvolvement: "" })).toThrow(
      SketchInputError
    );
  });
});

describe("タイトルファイルの申告の行", () => {
  it("未申告なら行を書かない (今までの中身のまま)", () => {
    expect(aiInvolvementTitleLine(null)).toBeNull();
    expect(titleFileContent("Waves")).toBe(
      `${TITLE_FILE_MARKER}\n# Waves\n\np5stage sketch\n`
    );
    expect(titleFileContent("Waves", null)).toBe(titleFileContent("Waves"));
  });

  it("申告したら「作者の申告」と添えた 1 行を足す", () => {
    expect(titleFileContent("Waves", "collaborative")).toBe(
      `${TITLE_FILE_MARKER}\n# Waves\n\np5stage sketch\n\nAI use: Collaborative (stated by the author) / AI の関与: 共作 (作者の申告)\n`
    );
  });

  it("保存の経路 (buildGistFiles) にも載る", () => {
    const files = buildGistFiles(
      { "sketch.js": "x" },
      { title: "Waves", aiInvolvement: "mostly_ai" }
    );
    expect(files["!Waves.md"]?.content).toContain("AI の関与: 主に AI");
  });

  it("見出しだけを書く経路 (buildTitleFiles) にも載る", () => {
    const files = buildTitleFiles(
      { files: { "sketch.js": "x" }, truncated: [], titleFiles: ["!Waves.md"] },
      "Waves",
      "human"
    );
    expect(files["!Waves.md"]?.content).toContain("AI の関与: 人間のみ");
  });
});

describe("updateSketch の aiInvolvement", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const OWNER = 7;
  const OTHER = 8;
  const SKETCH = "AAAAAAAAAAAAAAAA";
  let sqlite: DatabaseSync;
  let db: D1Database;

  /** `node:sqlite` を、ここで使う範囲の D1 の形に合わせる。 */
  function asD1(source: DatabaseSync): D1Database {
    const statement = (sql: string, args: SQLInputValue[]) => ({
      bind: (...next: SQLInputValue[]) => statement(sql, next),
      run: () => {
        const info = source.prepare(sql).run(...args);
        return Promise.resolve({
          success: true,
          results: [],
          meta: { changes: Number(info.changes) },
        });
      },
      first: () => Promise.resolve(source.prepare(sql).get(...args) ?? null),
    });
    return {
      prepare: (sql: string) => statement(sql, []),
    } as unknown as D1Database;
  }

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    db = asD1(sqlite);
    for (const name of readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${OWNER}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0)`
    );
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, title, visibility, created_at, updated_at)
         VALUES (?, ?, 'sketch', 'public', 0, 5)`
      )
      .run(SKETCH, OWNER);
  });

  it("既存の作品は未申告 (null) から始まる", async () => {
    expect((await getSketch(db, SKETCH))?.aiInvolvement).toBeNull();
  });

  it("申告だけを変えても updated_at は進めない", async () => {
    const updated = await updateSketch(
      db,
      SKETCH,
      OWNER,
      { aiInvolvement: "assisted" },
      100
    );
    expect(updated?.aiInvolvement).toBe("assisted");
    expect(updated?.updatedAt).toBe(5);
  });

  it("説明と一緒に変えたときは updated_at を進める", async () => {
    const updated = await updateSketch(
      db,
      SKETCH,
      OWNER,
      { description: "波", aiInvolvement: "human" },
      100
    );
    expect(updated?.aiInvolvement).toBe("human");
    expect(updated?.updatedAt).toBe(100);
  });

  it("未申告へ戻せる", async () => {
    await updateSketch(db, SKETCH, OWNER, { aiInvolvement: "mostly_ai" }, 100);
    const updated = await updateSketch(
      db,
      SKETCH,
      OWNER,
      { aiInvolvement: null },
      200
    );
    expect(updated?.aiInvolvement).toBeNull();
  });

  it("他人の作品は書き換えない", async () => {
    expect(
      await updateSketch(db, SKETCH, OTHER, { aiInvolvement: "human" }, 100)
    ).toBeNull();
    expect((await getSketch(db, SKETCH))?.aiInvolvement).toBeNull();
  });

  it("選べない値は D1 の CHECK も断る", () => {
    expect(() =>
      sqlite
        .prepare(`UPDATE sketches SET ai_involvement = 'robot' WHERE id = ?`)
        .run(SKETCH)
    ).toThrow();
  });
});

describe("saveSketchInfo の aiInvolvement", () => {
  const BASE: SketchInfo = {
    description: "説明",
    tags: [],
    aiInvolvement: null,
    remixNote: null,
  };
  let bodies: unknown[];

  beforeEach(() => {
    bodies = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ sketch: {} });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("変えたときだけ PATCH に載せる", async () => {
    await saveSketchInfo("SKETCH0000000000", BASE, BASE);
    await saveSketchInfo(
      "SKETCH0000000000",
      { ...BASE, aiInvolvement: "assisted" },
      BASE
    );
    await saveSketchInfo("SKETCH0000000000", BASE, {
      ...BASE,
      aiInvolvement: "assisted",
    });
    expect(bodies).toEqual([
      { description: "説明", tags: [] },
      { description: "説明", tags: [], aiInvolvement: "assisted" },
      { description: "説明", tags: [], aiInvolvement: null },
    ]);
  });
});
