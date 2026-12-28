/**
 * 本人のエディタに当てるスケッチ (#491 / ADR 0491)。
 *
 * - 選べるのは本人の作品だけ。消したら、選んだことも消える
 * - スクリプトは、この端末で本人が動かすと答えた中身と一致し、サーバーがいまの人の作品だと答えたときだけ動く
 * - 派生しただけの作品は当たらない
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

import type { EditorFiles } from "../src/lib/sketches/editor-files";
import { isSafeMode, safeModeUrl } from "../src/lib/sketches/safe-mode";
import { deleteSketch } from "../src/lib/sketches/store";
import {
  getEditorSketchId,
  loadEditorSketch,
  setEditorSketch,
} from "../src/lib/users/editor-sketch";
import {
  EditorSketch,
  type EditorSketchAnswer,
  type EditorSketchRecord,
  type EditorSketchView,
} from "../src/scripts/custom/editor-sketch";
import { sanitizeRecord } from "../src/scripts/custom/editor-sketch-store";

import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const ME = 1;
const OTHER = 2;
const MINE = "EditorSketch0001";
const THEIRS = "EditorSketch0002";

describe("選んだことの置き場", () => {
  let sqlite: DatabaseSync;
  let db: D1Database;

  beforeEach(() => {
    sqlite = migratedSqlite();
    db = asD1(sqlite);
    mocks.env.DB = db;
    for (const id of [ME, OTHER])
      sqlite
        .prepare(
          `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
           VALUES (?, ?, NULL, 0, 0)`
        )
        .run(id, `user${id}`);
    for (const [id, owner] of [
      [MINE, ME],
      [THEIRS, OTHER],
    ] as const)
      sqlite
        .prepare(
          `INSERT INTO sketches
             (id, owner_id, gist_id, title, visibility, created_at, updated_at,
              current_revision, published_revision)
           VALUES (?, ?, ?, 'x', 'unlisted', 0, 0, 'latest', 'sealed')`
        )
        .run(id, owner, `gist-${id}`);
    mocks.content.mockReset().mockResolvedValue({
      kind: "ready",
      files: { "editor.css": "a{}", "sketch.js": "draw()" },
    });
  });

  it("本人の作品を選ぶと、区切りを待たずに最新の版を渡し、やめると何も渡さない", async () => {
    expect(await loadEditorSketch(ME)).toEqual({ sketchId: null, files: null });
    expect(await setEditorSketch(db, ME, MINE)).toBe(true);
    expect(await loadEditorSketch(ME)).toEqual({
      sketchId: MINE,
      files: { css: "a{}", script: "" },
    });
    expect(mocks.content).toHaveBeenCalledWith(`gist-${MINE}`, "latest");
    expect(await getEditorSketchId(db, OTHER)).toBeNull();
    expect(await setEditorSketch(db, ME, null)).toBe(true);
    expect(await getEditorSketchId(db, ME)).toBeNull();
  });

  it("他人の作品と無い ID は選べず、前の選択が残る", async () => {
    await setEditorSketch(db, ME, MINE);
    for (const id of [THEIRS, "EditorSketch9999"])
      expect(await setEditorSketch(db, ME, id)).toBe(false);
    expect(await getEditorSketchId(db, ME)).toBe(MINE);
  });

  it("選んだ後に他人のものになっていたら、中身を渡さない", async () => {
    await setEditorSketch(db, ME, MINE);
    sqlite.prepare("UPDATE sketches SET owner_id = ?").run(OTHER);
    expect(await loadEditorSketch(ME)).toEqual({ sketchId: null, files: null });
  });

  it("作品を消すと、選んだことも消える", async () => {
    await setEditorSketch(db, ME, MINE);
    await setEditorSketch(db, OTHER, THEIRS);
    await deleteSketch(db, MINE, ME, 10);
    expect(await getEditorSketchId(db, ME)).toBeNull();
    expect(await getEditorSketchId(db, OTHER)).toBe(THEIRS);
  });

  it("今は読めなければ、選んだことだけを渡す", async () => {
    await setEditorSketch(db, ME, MINE);
    mocks.content.mockResolvedValue({ kind: "unavailable" });
    expect(await loadEditorSketch(ME)).toEqual({ sketchId: MINE, files: null });
  });
});

describe("当て方と確認", () => {
  const SCRIPT = "go()";
  const files: EditorFiles = { css: "a{}", script: SCRIPT };
  const using: EditorSketchAnswer = { userId: ME, sketchId: MINE, files };
  const approved: EditorSketchRecord = {
    userId: ME,
    css: "a{}",
    approved: SCRIPT,
    declined: null,
  };

  function setup({
    answer = using,
    record = null,
    safe = false,
    creating = false,
    openId = null,
    open = { css: "", script: "" },
    reply = true,
  }: {
    answer?: EditorSketchAnswer | null | Error;
    record?: EditorSketchRecord | null;
    safe?: boolean;
    creating?: boolean;
    openId?: string | null;
    open?: EditorFiles;
    reply?: boolean;
  } = {}) {
    const seen = {
      css: "",
      ran: [] as string[],
      reloads: 0,
      asked: [] as string[],
      record,
      view: null as EditorSketchView | null,
      chosen: [] as (string | null)[],
      openId,
      open,
    };
    const sketch = new EditorSketch({
      safe,
      record,
      creating,
      openSketchId: () => seen.openId,
      openFiles: () => seen.open,
      openHasFiles: () => seen.open.css !== "" || seen.open.script !== "",
      load: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
      choose: async (id) => void seen.chosen.push(id),
      ask: async (script) => {
        seen.asked.push(script);
        return reply;
      },
      setCss: (css) => void (seen.css = css),
      run: (script) => void seen.ran.push(script),
      reload: () => void seen.reloads++,
      store: (next) => void (seen.record = next),
      onView: (view) => void (seen.view = view),
    });
    return { sketch, seen };
  }

  it("初めての端末では CSS だけを当て、動かすと答えて初めてスクリプトが動く", async () => {
    const { sketch, seen } = setup();
    await sketch.start();
    expect(seen.css).toBe("a{}");
    expect(seen.ran).toEqual([]);
    expect(seen.view).toMatchObject({ scriptWaiting: true, notify: true });
    await sketch.review();
    expect(seen.asked).toEqual([SCRIPT]);
    expect(seen.ran).toEqual([SCRIPT]);
    expect(seen.record).toEqual(approved);
    expect(seen.view).toMatchObject({ scriptWaiting: false, notify: false });
  });

  it("答えた中身のままなら尋ねずに動かし、1 文字でも違えば動かさない", async () => {
    const same = setup({ record: approved });
    await same.sketch.start();
    expect(same.seen.ran).toEqual([SCRIPT]);

    const changed = setup({
      record: approved,
      answer: { ...using, files: { css: "", script: `${SCRIPT} ` } },
    });
    await changed.sketch.start();
    expect(changed.seen.ran).toEqual([]);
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
      answer: { ...using, files: { css: "", script: "new()" } },
    });
    await next.sketch.start();
    expect(next.seen.view?.notify).toBe(true);
  });

  it("別の人・ログインしていない・確かめられない間は、残した答えで動かさない", async () => {
    for (const answer of [
      { ...using, userId: OTHER },
      null,
      new Error("届かない"),
    ]) {
      const { sketch, seen } = setup({ record: approved, answer });
      await sketch.start();
      expect(seen.ran).toEqual([]);
    }
    const signedOut = setup({ record: approved, answer: null });
    expect(signedOut.seen.css).toBe("a{}");
    await signedOut.sketch.start();
    expect(signedOut.seen).toMatchObject({ css: "", record: null });
  });

  it("派生しただけでは当てず、使うと選んでから当てる", async () => {
    const { sketch, seen } = setup({
      answer: { userId: ME, sketchId: null, files: null },
      openId: MINE,
      open: files,
    });
    await sketch.start();
    expect(seen).toMatchObject({ css: "", ran: [], view: { open: "offer" } });
    await sketch.use(MINE);
    expect(seen).toMatchObject({
      css: "a{}",
      ran: [],
      chosen: [MINE],
      view: { open: "using", scriptWaiting: true, notify: false },
    });
  });

  it("使っている作品を開いている間は、書いているそばから CSS を当てる", async () => {
    const { sketch, seen } = setup({ openId: MINE, open: files });
    await sketch.start();
    seen.open = { css: "b{}", script: SCRIPT };
    sketch.sync();
    expect(seen.css).toBe("b{}");
    expect(seen.record?.css).toBe("b{}");
  });

  it("動かした後に直した分と、やめた分は、読み込み直して効かせる", async () => {
    const { sketch, seen } = setup({
      record: approved,
      openId: MINE,
      open: files,
    });
    await sketch.start();
    seen.open = { css: "", script: "new()" };
    sketch.sync();
    await sketch.review();
    expect(seen.ran).toEqual([SCRIPT]);
    expect(seen).toMatchObject({ reloads: 1, record: { approved: "new()" } });
    await sketch.stop();
    expect(seen).toMatchObject({ css: "", reloads: 2, chosen: [null] });
  });

  it("初めての 1 つは書いているうちから当たり、開いた後にログインしても使い始める", async () => {
    let answer: EditorSketchAnswer | null = null;
    const { sketch, seen } = setup({ creating: true, open: files, answer });
    await sketch.start();
    expect(seen).toMatchObject({ css: "a{}", view: { open: "creating" } });

    answer = { userId: ME, sketchId: MINE, files: null };
    const late = setup({ creating: true, open: files, answer });
    late.seen.openId = MINE;
    await late.sketch.use(MINE);
    expect(late.seen).toMatchObject({
      css: "a{}",
      view: { open: "using" },
      record: { userId: ME, css: "a{}" },
    });
  });

  it("コメントだけのスクリプトは、尋ねない", async () => {
    const view = async (script: string) => {
      const { sketch, seen } = setup({
        answer: { ...using, files: { css: "", script } },
      });
      await sketch.start();
      return seen.view?.scriptWaiting;
    };
    expect(await view("// 見本\n\n  // go()\n")).toBe(false);
    for (const script of ["// 見本\ngo()", "// 見本\u2028go()", "/**/go()"])
      expect(await view(script)).toBe(true);
  });

  it("セーフモードでは、答えた後でも何も当てない", async () => {
    const { sketch, seen } = setup({ safe: true, record: approved });
    await sketch.start();
    await sketch.review();
    expect(seen).toMatchObject({ css: "", ran: [], asked: [] });
    expect(seen.view?.notify).toBe(false);
  });

  it("壊れた記録は、動かすと答えていない側に倒す", () => {
    for (const value of [undefined, null, "x", [], { approved: SCRIPT }])
      expect(sanitizeRecord(value)).toBeNull();
    expect(sanitizeRecord({ userId: 1, css: 1, approved: true })).toEqual({
      userId: 1,
      css: "",
      approved: null,
      declined: null,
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
