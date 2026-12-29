/**
 * 作品に書いた CSS とスクリプトをエディタに当てる (#491 / ADR 0491)。
 *
 * - 全体に当てるのは、本人の「backstage」という名前の作品。人のものや消したものは読まない
 * - 開いている作品の分は、全体の後に重ねる
 * - スクリプトは、この端末で本人が動かすと答えた中身と一致するときだけ動く
 * - セーフモードの URL は、開いている作品の指定を残す
 */

import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: {} as { DB: unknown },
  content: vi.fn(),
}));
vi.mock("cloudflare:workers", () => ({ env: mocks.env }));
vi.mock("../src/lib/sketches/delivery", () => ({
  resolveRevisionContent: mocks.content,
}));

import {
  EMPTY_EDITOR_FILES,
  type EditorFiles,
} from "../src/lib/sketches/editor-files";
import { isSafeMode, safeModeUrl } from "../src/lib/sketches/safe-mode";
import { loadBackstage } from "../src/lib/users/editor-sketch";
import {
  EditorSketch,
  type BackstageAnswer,
  type EditorSketchRecord,
  type EditorSketchView,
} from "../src/scripts/custom/editor-sketch";
import { sanitizeRecord } from "../src/scripts/custom/editor-sketch-store";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const ME = 1;
const OTHER = 2;
const GLOBAL = "EditorSketch0001";
const OPEN = "EditorSketch0002";
const NONE = EMPTY_EDITOR_FILES;

describe("backstage という名前の作品を探す", () => {
  let sqlite: DatabaseSync;

  function insert(id: string, owner: number, title: string, createdAt = 0) {
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, gist_id, title, visibility, created_at, updated_at,
            current_revision, published_revision)
         VALUES (?, ?, ?, ?, 'unlisted', ?, 0, 'latest', 'sealed')`
      )
      .run(id, owner, `gist-${id}`, title, createdAt);
  }

  beforeEach(() => {
    sqlite = migratedSqlite();
    mocks.env.DB = asD1(sqlite);
    for (const id of [ME, OTHER])
      sqlite
        .prepare(
          `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
           VALUES (?, ?, NULL, 0, 0)`
        )
        .run(id, `user${id}`);
    mocks.content.mockReset().mockResolvedValue({
      kind: "ready",
      files: {
        "editor.json": "{}",
        "editor.css": "a{}",
        "sketch.js": "draw()",
      },
    });
  });

  it("名前の大文字と小文字を区別せず、区切りを待たずに最新の版を渡す", async () => {
    insert(GLOBAL, ME, "Backstage");
    expect(await loadBackstage(ME)).toEqual({
      sketchId: GLOBAL,
      files: { settings: "{}", css: "a{}", script: "" },
    });
    expect(mocks.content).toHaveBeenCalledWith(`gist-${GLOBAL}`, "latest");
  });

  it("人のもの・ほかの名前・消したものは読まない", async () => {
    insert("EditorSketch0003", OTHER, "backstage");
    insert("EditorSketch0004", ME, "backstage 2");
    insert(GLOBAL, ME, "backstage");
    sqlite
      .prepare("UPDATE sketches SET deleted_at = 1 WHERE id = ?")
      .run(GLOBAL);
    expect(await loadBackstage(ME)).toEqual({ sketchId: null, files: null });
    expect(mocks.content).not.toHaveBeenCalled();
  });

  it("同じ名前が 2 つあれば、先に作ったほうを使い続ける", async () => {
    insert(OPEN, ME, "backstage", 20);
    insert(GLOBAL, ME, "backstage", 10);
    expect((await loadBackstage(ME)).sketchId).toBe(GLOBAL);
  });

  it("今は読めなければ、どれを使うかだけを渡す", async () => {
    insert(GLOBAL, ME, "backstage");
    mocks.content.mockResolvedValue({ kind: "unavailable" });
    expect(await loadBackstage(ME)).toEqual({ sketchId: GLOBAL, files: null });
  });
});

describe("当て方と確認", () => {
  const ALL: EditorFiles = { settings: "{all}", css: "all{}", script: "all()" };
  const OWN: EditorFiles = { settings: "{own}", css: "own{}", script: "own()" };
  const found: BackstageAnswer = { userId: ME, sketchId: GLOBAL, files: ALL };
  const missing: BackstageAnswer = { userId: ME, sketchId: null, files: null };
  const approved: EditorSketchRecord = {
    userId: ME,
    settings: "{all}",
    css: "all{}",
    approved: ["all()", "own()"],
    declined: [],
  };

  function setup({
    answer = found,
    record = null,
    safe = false,
    openId = OPEN,
    open = NONE,
    reply = true,
  }: {
    answer?: BackstageAnswer | null | Error;
    record?: EditorSketchRecord | null;
    safe?: boolean;
    openId?: string | null;
    open?: EditorFiles;
    reply?: boolean;
  } = {}) {
    const seen = {
      css: null as readonly [string, string] | null,
      settings: null as readonly [string, string] | null,
      /** 尋ねている間に当たっていた CSS。 */
      cssWhileAsking: null as readonly [string, string] | null,
      ran: [] as string[],
      asked: [] as string[],
      reloads: 0,
      record,
      view: null as EditorSketchView | null,
      open,
    };
    const sketch: EditorSketch = new EditorSketch({
      safe,
      record,
      openSketchId: () => openId,
      openFiles: () => seen.open,
      load: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
      ask: async (source, script) => {
        seen.asked.push(`${source}: ${script}`);
        sketch.sync();
        seen.cssWhileAsking = seen.css;
        return reply;
      },
      setCss: (...css) => void (seen.css = css),
      setSettings: (...settings) => void (seen.settings = settings),
      run: (script) => void seen.ran.push(script),
      reload: () => void seen.reloads++,
      store: (next) => void (seen.record = next),
      onView: (view) => void (seen.view = view),
    });
    return { sketch, seen };
  }

  it("CSS は全体の後に個別を重ね、スクリプトは答えるまでどちらも動かさない", async () => {
    const { sketch, seen } = setup({ open: OWN });
    await sketch.start();
    expect(seen.css).toEqual(["all{}", "own{}"]);
    expect(seen.settings).toEqual(["{all}", "{own}"]);
    expect(seen.ran).toEqual([]);
    expect(seen.view).toEqual({
      openWaiting: true,
      notify: true,
      active: true,
    });
    await sketch.review();
    expect(seen.asked).toEqual(["backstage: all()", "open: own()"]);
    expect(seen.ran).toEqual(["all()", "own()"]);
    expect(seen.record).toEqual(approved);
    expect(seen.view).toMatchObject({ openWaiting: false, notify: false });
  });

  it("尋ねている間は、人の書いた CSS で画面を変えさせない", async () => {
    const { sketch, seen } = setup({ open: OWN });
    await sketch.start();
    await sketch.review();
    expect(seen.cssWhileAsking).toEqual(["", ""]);
    expect(seen.css).toEqual(["all{}", "own{}"]);
  });

  it("答えた中身のままなら、全体、個別の順に動かし、1 文字でも違えば動かさない", async () => {
    const same = setup({ record: approved, open: OWN });
    await same.sketch.start();
    expect(same.seen.ran).toEqual(["all()", "own()"]);
    expect(same.seen.view?.notify).toBe(false);

    const changed = setup({
      record: approved,
      open: { ...NONE, script: "own() " },
    });
    await changed.sketch.start();
    expect(changed.seen.ran).toEqual(["all()"]);
    expect(changed.seen.view?.notify).toBe(true);
  });

  it("動かさないと答えたら、中身が変わるまで知らせない", async () => {
    const { sketch, seen } = setup({ reply: false });
    await sketch.start();
    await sketch.review();
    expect(seen.ran).toEqual([]);
    expect(seen.view?.notify).toBe(false);

    const next = setup({
      record: seen.record,
      answer: { ...found, files: { ...NONE, script: "new()" } },
    });
    await next.sketch.start();
    expect(next.seen.view?.notify).toBe(true);
  });

  it("別の人・ログインしていない・確かめられない間は、残した答えで動かさない", async () => {
    for (const answer of [
      { ...found, userId: OTHER },
      null,
      new Error("届かない"),
    ]) {
      const { sketch, seen } = setup({ record: approved, answer, open: OWN });
      await sketch.start();
      expect(seen.ran).toEqual([]);
    }
    const signedOut = setup({ record: approved, answer: null });
    expect(signedOut.seen.css).toEqual(["all{}", ""]);
    expect(signedOut.seen.settings).toEqual(["{all}", ""]);
    await signedOut.sketch.start();
    expect(signedOut.seen).toMatchObject({ css: ["", ""], record: null });
  });

  it("backstage を開いている間は、書いているそばから当て、二重には当てない", async () => {
    const { sketch, seen } = setup({
      record: approved,
      openId: GLOBAL,
      open: ALL,
    });
    await sketch.start();
    expect(seen.css).toEqual(["", "all{}"]);
    expect(seen.ran).toEqual(["all()"]);
    seen.open = { settings: "{next}", css: "next{}", script: "all()" };
    sketch.sync();
    expect(seen.css).toEqual(["", "next{}"]);
    expect(seen.settings).toEqual(["", "{next}"]);
    expect(seen.record).toMatchObject({ settings: "{next}", css: "next{}" });
  });

  it("書いている途中のスクリプトは知らせず、頼まれたら尋ねる", async () => {
    const { sketch, seen } = setup({ answer: missing });
    await sketch.start();
    seen.open = OWN;
    sketch.sync();
    expect(seen.view).toMatchObject({ openWaiting: true, notify: false });
    await sketch.reviewOpen();
    expect(seen.ran).toEqual(["own()"]);
    // 動かした後に直した分は、読み込み直して効かせる。
    seen.open = { ...NONE, script: "next()" };
    await sketch.reviewOpen();
    expect(seen).toMatchObject({ ran: ["own()"], reloads: 1 });
    expect(seen.record?.approved).toEqual(["own()", "next()"]);
  });

  it("コメントだけのスクリプトは、尋ねない", async () => {
    const waits = async (script: string) => {
      const { sketch, seen } = setup({ open: { ...NONE, script } });
      await sketch.start();
      return seen.view?.openWaiting;
    };
    expect(await waits("// 見本\n\n  // go()\n")).toBe(false);
    for (const script of ["// 見本\ngo()", "// 見本\u2028go()", "/**/go()"])
      expect(await waits(script)).toBe(true);
  });

  it("セーフモードでは、答えた後でも何も当てない", async () => {
    const { sketch, seen } = setup({ safe: true, record: approved, open: OWN });
    await sketch.start();
    await sketch.review();
    await sketch.reviewOpen();
    expect(seen).toMatchObject({
      css: null,
      settings: null,
      ran: [],
      asked: [],
    });
    expect(seen.view?.notify).toBe(false);
  });

  it("壊れた記録は、動かすと答えていない側に倒す", () => {
    for (const value of [undefined, null, "x", [], { approved: ["all()"] }])
      expect(sanitizeRecord(value)).toBeNull();
    expect(
      sanitizeRecord({ userId: 1, css: 1, approved: "all()", declined: [1] })
    ).toEqual({
      userId: 1,
      settings: "",
      css: "",
      approved: [],
      declined: [],
    });
    expect(sanitizeRecord(approved)).toEqual(approved);
  });
});

describe("セーフモード", () => {
  it("印が付いていれば、値が無くてもセーフモード", () => {
    expect(isSafeMode("?safe")).toBe(true);
    expect(isSafeMode("?sketch=a&safe=")).toBe(true);
    expect(isSafeMode("?sketch=safe")).toBe(false);
    expect(isSafeMode("")).toBe(false);
  });

  it("出入りしても、開いている作品の指定は残る", () => {
    const url = "https://p5stage.org/ja/edit?sketch=abc";
    const safe = safeModeUrl(url, true);
    expect(isSafeMode(new URL(safe).search)).toBe(true);
    expect(new URL(safe).searchParams.get("sketch")).toBe("abc");
    expect(safeModeUrl(safe, false)).toBe(url);
  });
});
