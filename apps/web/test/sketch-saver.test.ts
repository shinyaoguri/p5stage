/**
 * 保存の段取り (Phase 2-3)。
 *
 * 保存は「押したら送る」だけでは足りない。**初回は器を作ってから**送る、
 * **保存中に来た変更を落とさない**、**別の作品へ切り替えたら飛んでいる保存の結果を
 * 反映しない** — どれも取りこぼすと、静かに内容が失われる側に倒れる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DOC_IDLE_MS,
  SketchSaver,
  type SaveState,
  UNCONFIRMED_SAVE_MESSAGE,
} from "../src/scripts/sketch/sketch-saver";
import {
  nextSyncCheckDelay,
  SYNC_CHECK_FIRST_MS,
  SYNC_CHECK_MAX_MS,
} from "../src/scripts/sketch/save-sync";
import { formatSavedAt } from "../src/scripts/ui/format-saved-at";

const FILES = { "index.html": "<!doctype html>", "sketch.js": "// hi" };

const GIST = {
  id: "abc123",
  url: "https://gist.github.com/u/abc123",
  revision: "cafe1234",
};

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

/** 送った中身 (送った順)。 */
const sent = (calls: readonly Call[]) =>
  calls.map((call) => (call.body as { files: unknown }).files);

/**
 * エンドポイントごとに応答を決める fetch。
 *
 * 実際の順番 (POST /api/sketches → PUT .../files) を確かめたいので、
 * 呼ばれた記録も残す。
 */
function stubApi(
  handlers: {
    create?: () => Response;
    put?: () => Response;
  } = {}
): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? "GET",
        body: init.body === undefined ? null : JSON.parse(String(init.body)),
      });

      if (url === "/api/sketches") {
        return Promise.resolve(
          handlers.create?.() ??
            Response.json(
              { sketch: { id: "SKETCH0000000000" } },
              { status: 201 }
            )
        );
      }
      return Promise.resolve(handlers.put?.() ?? Response.json({ gist: GIST }));
    })
  );
  return calls;
}

function createSaver(options: { sketchId?: string | null } = {}): {
  saver: SketchSaver;
  states: SaveState[];
  created: string[];
} {
  const states: SaveState[] = [];
  const created: string[] = [];
  const saver = new SketchSaver({
    getFiles: () => FILES,
    onState: (state) => states.push(state),
    onCreated: (id) => created.push(id),
    sketchId: options.sketchId ?? null,
  });
  return { saver, states, created };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("初回の保存", () => {
  it("器を作ってから中身を送る", async () => {
    const calls = stubApi();
    const { saver, created } = createSaver();

    await saver.saveNow({
      title: "波紋",
      visibility: "public",
    });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /api/sketches",
      "PUT /api/sketches/SKETCH0000000000/files",
    ]);
    // ライセンスは送らない (すべての作品が CC BY 4.0 — ADR 0098)。
    expect(calls[0]?.body).toEqual({
      title: "波紋",
      visibility: "public",
    });
    expect(calls[1]?.body).toEqual({ files: FILES });
    // URL に載せ直せるよう、できた ID を知らせる。
    expect(created).toEqual(["SKETCH0000000000"]);
    expect(saver.state.status).toBe("saved");
    expect(saver.state.gist).toEqual(GIST);
  });

  it("できた作品の公開範囲も、サーバの応答で知らせる (#302)", async () => {
    // 保存を押してから作成の応答が返るまでに設定の公開範囲を変えられても、知らせは
    // 作られた値を言う。応答から読めなければ送った値に倒す。
    const respond = (visibility: unknown) => () =>
      Response.json(
        { sketch: { id: "SKETCH0000000000", visibility } },
        { status: 201 }
      );
    const seen: unknown[] = [];
    for (const visibility of ["unlisted", "public", "secret"]) {
      stubApi({ create: respond(visibility) });
      const saver = new SketchSaver({
        getFiles: () => FILES,
        onState: () => {},
        onCreated: (_id, created) => seen.push(created.visibility),
        sketchId: null,
      });
      await saver.saveNow({
        title: "波紋",
        visibility: "public",
      });
    }

    expect(seen).toEqual(["unlisted", "public", "public"]);
  });

  it("できた作品の名前を知らせる。応答から読めなければ送った名前 (#780)", async () => {
    // エディタはこの名前を「正本に載っている名前」として覚え、作っている間に付け替えた
    // 名前だけを改めて送る。画面の今の名前を覚えると、その付け替えが送られない。
    const respond = (title: unknown) => () =>
      Response.json(
        { sketch: { id: "SKETCH0000000000", visibility: "unlisted", title } },
        { status: 201 }
      );
    const seen: unknown[] = [];
    for (const title of ["波紋 (作られた名前)", undefined]) {
      stubApi({ create: respond(title) });
      const saver = new SketchSaver({
        getFiles: () => FILES,
        onState: () => {},
        onCreated: (_id, created) => seen.push(created.title),
        sketchId: null,
      });
      await saver.saveNow({ title: " 波紋 ", visibility: "unlisted" });
    }

    expect(seen).toEqual(["波紋 (作られた名前)", "波紋"]);
  });

  it("自動保存では作らない", () => {
    const calls = stubApi();
    const { saver } = createSaver();

    saver.markDirty();
    saver.scheduleSave(FILES);
    vi.runAllTimers();

    // 利用者の GitHub に物を作る操作なので、最初の 1 回は明示の保存だけ。
    expect(calls).toEqual([]);
    expect(saver.state.status).toBe("unsaved");
  });
});

describe("保存済みの作品", () => {
  it("実行のたびに間引いて送る", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);

    saver.markDirty();
    saver.scheduleSave(FILES);
    saver.scheduleSave(FILES);
    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("PUT");
  });

  it("変更が無ければ送らない", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);

    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();
    await saver.saveNow();

    // 同じ内容のリビジョンを積むと履歴が読みにくくなるだけ。
    expect(calls).toEqual([]);
  });

  it("保存中の打鍵だけでは送り直さない (実行も保存もしていない中身は送らない — #665)", async () => {
    const calls = stubApi();
    let current: Record<string, string> = FILES;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    const saving = saver.saveNow();
    current = { ...FILES, "sketch.js": "// 保存中に打った" };
    saver.markDirty();
    await saving;
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(1);
    // 送っていない打鍵は手元 (と下書き) に残る。「保存済み」のまま見せない (ADR 1461)。
    expect(saver.hasUnsentChanges).toBe(true);
    expect(saver.state).toMatchObject({ status: "dirty", pending: "run" });
  });
});

describe("保存ボタンが無くても残る・分かる (ADR 1461)", () => {
  const ID = "SKETCH0000000000";
  type Files = Record<string, string>;
  const README = { ...FILES, "README.md": "# 波紋" };

  function open(files: Files): {
    saver: SketchSaver;
    edit: (name: string, text: string) => void;
    current: () => Files;
  } {
    let current = files;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: ID,
    });
    saver.adopt(ID, GIST, files);
    return {
      saver,
      current: () => current,
      edit: (name, text) => {
        current = { ...current, [name]: text };
        saver.markDirty(name);
      },
    };
  }

  it("解説は書く手が止まったら送る。実行していないほかの変更は混ぜない", async () => {
    const calls = stubApi();
    const { saver, edit } = open(README);

    edit("sketch.js", "// まだ動かしていない");
    edit("README.md", "# 波紋\n");
    await vi.advanceTimersByTimeAsync(DOC_IDLE_MS - 1000);
    edit("README.md", "# 波紋\n\n押すと広がる。");
    await vi.advanceTimersByTimeAsync(DOC_IDLE_MS - 1000);
    expect(calls).toHaveLength(0);
    await vi.runAllTimersAsync();

    expect(sent(calls)).toEqual([
      { ...README, "README.md": "# 波紋\n\n押すと広がる。" },
    ]);
    // コードはまだ送っていない。次に実行したら送る。
    expect(saver.state).toMatchObject({ status: "dirty", pending: "run" });
  });

  it("解説だけを書いたなら、送った後は保存済みになる", async () => {
    const calls = stubApi();
    const { saver, edit } = open(README);

    edit("README.md", "# 波紋\n\n押すと広がる。");
    expect(saver.state).toMatchObject({ status: "dirty", pending: "soon" });
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(1);
    expect(saver.state.status).toBe("saved");
  });

  it("解説を書いてすぐ実行したら、版は 1 つだけ", async () => {
    const calls = stubApi();
    const { saver, edit, current } = open(README);

    edit("README.md", "# 波紋\n\n押すと広がる。");
    saver.scheduleSave(current());
    await vi.runAllTimersAsync();

    expect(sent(calls)).toEqual([current()]);
  });

  it("実行したら待っていれば送ると言い、その後に打ったら次の実行だと言う", () => {
    stubApi();
    const { saver, edit, current } = open(README);

    edit("sketch.js", "// 1");
    expect(saver.state.pending).toBe("run");
    saver.scheduleSave(current());
    expect(saver.state.pending).toBe("soon");
    edit("sketch.js", "// 2");
    expect(saver.state.pending).toBe("run");
  });

  it("元に戻して実行したら、送らずに保存済みへ戻る", async () => {
    const calls = stubApi();
    const { saver, edit } = open(README);

    edit("sketch.js", "// 試し");
    edit("sketch.js", README["sketch.js"] ?? "");
    saver.scheduleSave(README);
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
    expect(saver.state.status).toBe("saved");
    expect(saver.hasUnsentChanges).toBe(false);
  });

  it("下書きから戻したままの中身は、待っても実行しても送らないと言う", () => {
    const { saver } = open(README);
    saver.markRestored();
    expect(saver.state).toMatchObject({ status: "dirty", pending: "manual" });
  });

  it("保存できない理由の種類を言う", async () => {
    const answer = { status: 503 };
    stubApi({ put: () => Response.json({}, { status: answer.status }) });
    for (const [status, failure] of [
      [503, "server"],
      [401, "loggedOut"],
      [400, "rejected"],
    ] as const) {
      answer.status = status;
      const { saver, edit } = open(README);
      edit("sketch.js", `// ${status}`);
      await saver.saveNow();
      expect(saver.state).toMatchObject({ status: "error", failure });
    }
  });
});

describe("自動保存は実行した中身を送る (#665)", () => {
  const RUN_A = { "index.html": "<!doctype html>", "sketch.js": "// A" };
  const RUN_B = { "index.html": "<!doctype html>", "sketch.js": "// B" };
  const TYPED = { "index.html": "<!doctype html>", "sketch.js": "// typed" };

  /** エディタの今の中身を差し替えられる saver。 */
  function createEditingSaver(): {
    saver: SketchSaver;
    edit: (files: Record<string, string>) => void;
  } {
    let current: Record<string, string> = FILES;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST, FILES);
    return {
      saver,
      edit: (files) => {
        current = files;
        saver.markDirty();
      },
    };
  }

  it("実行した後の打鍵は送らず、実行した中身を送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleSave(RUN_A);
    // 間引きの待ちの間に打つ。まだ実行していない。
    edit(TYPED);
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ files: RUN_A });
    expect(saver.state.savedFiles).toEqual(RUN_A);
    // 打った分は送っていない。下書きに残す。
    expect(saver.hasUnsentChanges).toBe(true);
  });

  it("続けて実行したら、途中の版も実行した順に送る (#1228)", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleSave(RUN_A);
    edit(RUN_B);
    saver.scheduleSave(RUN_B);
    await vi.runAllTimersAsync();

    expect(sent(calls)).toEqual([RUN_A, RUN_B]);
    expect(saver.hasUnsentChanges).toBe(false);
  });

  it("明示の保存は、その時点の編集内容を送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleSave(RUN_A);
    edit(TYPED);
    await saver.saveNow();
    await vi.runAllTimersAsync();

    // 先に実行した版も、その前に残す (#1228)。
    expect(sent(calls)).toEqual([RUN_A, TYPED]);
    expect(saver.hasUnsentChanges).toBe(false);
  });

  it("保存中に実行したら、着地の後にその実行の中身を送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    const saving = saver.saveNow();
    edit(RUN_B);
    saver.scheduleSave(RUN_B);
    await saving;
    await vi.runAllTimersAsync();

    expect(
      calls.map((call) => (call.body as { files: unknown }).files)
    ).toEqual([RUN_A, RUN_B]);
  });

  it("保存済みの中身と同じ中身を実行しても送らない", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    edit(FILES);
    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
  });

  it("試してから戻した実行は、試した版も戻した版も送る (A → B → A — #1228)", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    for (const files of [RUN_A, FILES, FILES, RUN_A]) {
      edit(files);
      saver.scheduleSave(files);
    }
    await vi.runAllTimersAsync();

    expect(sent(calls)).toEqual([RUN_A, FILES, RUN_A]);
  });
});

describe("構文エラーの実行を自動保存から外す (#959)", () => {
  const RUN_A = { "index.html": "<!doctype html>", "sketch.js": "// A" };
  const BROKEN = { "index.html": "<!doctype html>", "sketch.js": "if (" };
  const RUN_C = { "index.html": "<!doctype html>", "sketch.js": "// C" };

  /** 構文の答えを手で返せる実行。 */
  function deferred(): {
    promise: Promise<"syntax-error" | null>;
    resolve: (value: "syntax-error" | null) => void;
  } {
    let resolve: (value: "syntax-error" | null) => void = () => {};
    const promise = new Promise<"syntax-error" | null>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function createEditingSaver(): {
    saver: SketchSaver;
    states: SaveState[];
    edit: (files: Record<string, string>) => void;
  } {
    let current: Record<string, string> = FILES;
    const states: SaveState[] = [];
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: (state) => states.push(state),
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST, FILES);
    return {
      saver,
      states,
      edit: (files) => {
        current = files;
        saver.markDirty();
      },
    };
  }

  const sentFiles = (calls: Call[]) =>
    calls.map((call) => (call.body as { files: unknown }).files);

  it("構文エラーのある実行は送らず、外したことを知らせる", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(BROKEN);
    saver.scheduleCheckedSave(BROKEN, Promise.resolve("syntax-error"));
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
    expect(saver.state.skippedRun).toBe("syntax-error");
    expect(saver.state.status).toBe("dirty");
    // 送っていないので、下書きは消さない。
    expect(saver.hasUnsentChanges).toBe(true);
  });

  it("構文エラーの無い実行は今までどおり送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, Promise.resolve(null));
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_A]);
    expect(saver.state.skippedRun).toBeNull();
  });

  it("直して実行したら、外したことを下ろして送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(BROKEN);
    saver.scheduleCheckedSave(BROKEN, Promise.resolve("syntax-error"));
    await vi.runAllTimersAsync();
    edit(RUN_C);
    saver.scheduleCheckedSave(RUN_C, Promise.resolve(null));
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_C]);
    expect(saver.state.skippedRun).toBeNull();
  });

  it("予約していた前の動く実行は取り消さない (直前の動く版として送る)", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, Promise.resolve(null));
    edit(BROKEN);
    saver.scheduleCheckedSave(BROKEN, Promise.resolve("syntax-error"));
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_A]);
    expect(saver.state.skippedRun).toBe("syntax-error");
  });

  it("答えは実行した順に当てる (後の構文エラーの答えが先に着いても、前の動く実行を送る)", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();
    const first = deferred();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, first.promise);
    edit(BROKEN);
    saver.scheduleCheckedSave(BROKEN, Promise.resolve("syntax-error"));
    await vi.advanceTimersByTimeAsync(10);
    // 後の答えは先に着いているが、前の答えを待っている。
    expect(saver.state.skippedRun).toBeNull();
    first.resolve(null);
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_A]);
    expect(saver.state.skippedRun).toBe("syntax-error");
  });

  it("手動保存は構文エラーがあっても送り、外したことを下ろす", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(BROKEN);
    saver.scheduleCheckedSave(BROKEN, Promise.resolve("syntax-error"));
    await vi.runAllTimersAsync();
    await saver.saveNow();

    expect(sentFiles(calls)).toEqual([BROKEN]);
    expect(saver.state.skippedRun).toBeNull();
    expect(saver.state.status).toBe("saved");
  });

  it("答えを待つ間に手動保存したら、その答えでは予約し直さない (古い実行で上書きしない)", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();
    const answer = deferred();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, answer.promise);
    // 実行の後に打ってから保存した。送るのは保存した時点の中身。
    edit(RUN_C);
    await saver.saveNow();
    answer.resolve(null);
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_C]);
  });

  it("答えを待つ間に別の作品へ切り替えたら、前の作品の実行は送らない", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();
    const answer = deferred();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, answer.promise);
    saver.adopt("OTHER00000000000", { ...GIST, id: "other" }, FILES);
    answer.resolve(null);
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
  });

  it("答えが来なければ、今までどおり送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, new Promise(() => {}));
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_A]);
  });

  it("答えが失敗しても、今までどおり送る", async () => {
    const calls = stubApi();
    const { saver, edit } = createEditingSaver();

    edit(RUN_A);
    saver.scheduleCheckedSave(RUN_A, Promise.reject(new Error("worker")));
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([RUN_A]);
  });

  it("Gist がまだ無い作品では、外したとは言わない (そもそも自動保存しない)", async () => {
    stubApi();
    const { saver } = createSaver();

    saver.scheduleCheckedSave(BROKEN, Promise.resolve("syntax-error"));
    await vi.runAllTimersAsync();

    expect(saver.state.skippedRun).toBeNull();
  });
});

describe("復元しただけの下書きは自動保存しない (#1057)", () => {
  const DRAFT = { "index.html": "<!doctype html>", "sketch.js": "// draft" };
  const EDITED = { "index.html": "<!doctype html>", "sketch.js": "// edited" };
  const clean = () => Promise.resolve(null);

  /** 作品の版は `FILES`、エディタの中身は下書き (`DRAFT`) で開いた saver。 */
  function openWithDraft(): {
    saver: SketchSaver;
    edit: (files: Record<string, string>) => void;
  } {
    let current: Record<string, string> = DRAFT;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST, FILES);
    saver.markRestored();
    return {
      saver,
      edit: (files) => {
        current = files;
        saver.markDirty();
      },
    };
  }

  const sentFiles = (calls: Call[]) =>
    calls.map((call) => (call.body as { files: unknown }).files);

  it("開いた直後の実行も、編集せずに実行し直した分も送らない。未保存とは言う", async () => {
    const calls = stubApi();
    const { saver } = openWithDraft();

    saver.scheduleCheckedSave(DRAFT, clean());
    await vi.runAllTimersAsync();
    saver.scheduleCheckedSave(DRAFT, clean());
    saver.scheduleSave(DRAFT);
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
    expect(saver.state.status).toBe("dirty");
    expect(saver.hasUnsentChanges).toBe(true);
  });

  it("編集したら、次の実行から送る", async () => {
    const calls = stubApi();
    const { saver, edit } = openWithDraft();
    saver.scheduleCheckedSave(DRAFT, clean());
    await vi.runAllTimersAsync();

    edit(EDITED);
    saver.scheduleCheckedSave(EDITED, clean());
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([EDITED]);
  });

  it("構文の答えを待つ間に打っても、打つ前に実行した復元の中身は送らない", async () => {
    const calls = stubApi();
    const { saver, edit } = openWithDraft();
    let answer: (value: null) => void = () => {};
    saver.scheduleCheckedSave(
      DRAFT,
      new Promise<null>((resolve) => {
        answer = resolve;
      })
    );

    edit(EDITED);
    answer(null);
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
    expect(saver.hasUnsentChanges).toBe(true);
  });

  it("編集する前でも、明示の保存は送る", async () => {
    const calls = stubApi();
    const { saver } = openWithDraft();
    saver.scheduleCheckedSave(DRAFT, clean());

    await saver.saveNow();
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([DRAFT]);
    expect(saver.state.status).toBe("saved");
  });

  it("明示の保存が失敗しても、送ると決めた後の実行は送る", async () => {
    let fail = true;
    const calls = stubApi({
      put: () =>
        fail
          ? new Response(null, { status: 502 })
          : Response.json({ gist: GIST }),
    });
    const { saver } = openWithDraft();
    await saver.saveNow();
    expect(saver.state.status).toBe("error");

    fail = false;
    saver.scheduleCheckedSave(DRAFT, clean());
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([DRAFT, DRAFT]);
    expect(saver.state.status).toBe("saved");
  });

  it("別の作品を開いたら持ち越さない", async () => {
    const calls = stubApi();
    const { saver } = openWithDraft();

    saver.adopt("SKETCH1111111111", GIST, FILES);
    saver.scheduleCheckedSave(EDITED, clean());
    await vi.runAllTimersAsync();

    expect(sentFiles(calls)).toEqual([EDITED]);
  });
});

describe("一覧に載せない理由 (#551)", () => {
  function holdSaver(): { saver: SketchSaver; holds: unknown[] } {
    const holds: unknown[] = [];
    const saver = new SketchSaver({
      getFiles: () => FILES,
      onState: () => {},
      onListingHold: (hold) => holds.push(hold),
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST);
    return { saver, holds };
  }

  it("保存が着地するたびに、応答の判定を知らせる", async () => {
    let hold: string | null = "unchanged_fork";
    stubApi({
      put: () => Response.json({ gist: GIST, sketch: { listingHold: hold } }),
    });
    const { saver, holds } = holdSaver();

    saver.markDirty();
    await saver.saveNow();
    hold = null;
    saver.markDirty();
    await saver.saveNow();

    expect(holds).toEqual(["unchanged_fork", null]);
  });

  it("応答に作品が無ければ知らせない (判定が分からないのに消さない)", async () => {
    stubApi({ put: () => Response.json({ gist: GIST }) });
    const { saver, holds } = holdSaver();

    saver.markDirty();
    await saver.saveNow();

    expect(holds).toEqual([]);
  });
});

describe("着地で渡す、保存が送った中身 (#334)", () => {
  /**
   * 呼ぶたびに中身が変わる getFiles。保存のリクエスト中に書き換えた (打鍵した) ことにする。
   */
  function editingSaver(): {
    saver: SketchSaver;
    states: SaveState[];
    edit: (code: string) => void;
  } {
    let current: Record<string, string> = { ...FILES };
    const states: SaveState[] = [];
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: (state) => states.push(state),
      sketchId: "SKETCH0000000000",
    });
    return {
      saver,
      states,
      edit: (code) => {
        current = { ...current, "sketch.js": code };
        saver.markDirty();
      },
    };
  }

  it("保存できた状態は、その保存が送った中身を持つ", async () => {
    stubApi();
    const { saver, states, edit } = editingSaver();
    saver.adopt("SKETCH0000000000", GIST);
    edit("// sent");

    await saver.saveNow();

    const saved = states.filter((state) => state.status === "saved").at(-1);
    expect(saved?.savedFiles).toEqual({ ...FILES, "sketch.js": "// sent" });
  });

  it("リクエスト中に書き換えた分は、最初の着地の中身に混ぜない", async () => {
    // 未送信の変更がある着地 (`hasUnsentChanges`) でも、比べるべきは画面の今の中身
    // ではなく、その保存が送った中身。
    const calls = stubApi();
    const { saver, states, edit } = editingSaver();
    saver.adopt("SKETCH0000000000", GIST);
    edit("// first");

    const saving = saver.saveNow();
    edit("// second");
    // 書き換えた分を送るのは、それを実行したとき (#665)。
    saver.scheduleSave({ ...FILES, "sketch.js": "// second" });
    await saving;
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(2);
    const landed = states
      .filter((state) => state.status === "saved")
      .map((state) => state.savedFiles?.["sketch.js"]);
    // adopt の着地 (開いただけ — 何も送っていない) は中身を持たない。
    expect(landed).toEqual([undefined, "// first", "// second"]);
  });

  it("開いただけ・切り離した・凍結した状態は、送った中身を持たない", async () => {
    stubApi();
    const { saver, edit } = editingSaver();
    saver.adopt("SKETCH0000000000", GIST);
    expect(saver.state.savedFiles).toBeNull();

    edit("// sent");
    await saver.saveNow();
    expect(saver.state.savedFiles).not.toBeNull();

    // 別の作品を開いた・新しく始めた — 前の作品の中身と比べさせない。
    saver.adopt("SKETCH0000000001", GIST);
    expect(saver.state.savedFiles).toBeNull();

    edit("// again");
    await saver.saveNow();
    saver.detach();
    expect(saver.state.savedFiles).toBeNull();

    saver.adopt("SKETCH0000000000", GIST);
    edit("// once more");
    await saver.saveNow();
    saver.freeze();
    expect(saver.state.savedFiles).toBeNull();
  });
});

describe("失敗したとき", () => {
  it("理由を残し、内容は未保存のまま抱えておく", async () => {
    stubApi({
      put: () =>
        Response.json(
          { error: "unauthorized", message: "ログインが必要です" },
          { status: 401 }
        ),
    });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    expect(saver.state.status).toBe("error");
    expect(saver.state.message).toBe("ログインが必要です");
  });

  it("失敗のあと、次の保存で送り直せる", async () => {
    let failing = true;
    const calls = stubApi({
      put: () =>
        failing
          ? new Response("", { status: 502 })
          : Response.json({ gist: GIST }),
    });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();
    failing = false;
    await saver.saveNow();

    expect(calls).toHaveLength(2);
    expect(saver.state.status).toBe("saved");
  });

  it("打鍵では失敗の理由を消さない", async () => {
    stubApi({ put: () => new Response("", { status: 502 }) });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    await saver.saveNow();

    saver.markDirty();

    // 消えると、なぜ保存できていないのか分からないまま書き続けることになる。
    expect(saver.state.status).toBe("error");
  });
});

describe("別の作品へ切り替えたとき", () => {
  it("予約していた自動保存は前の作品へ飛ばない", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    saver.scheduleSave(FILES);

    saver.detach();
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
    expect(saver.state.sketchId).toBeNull();
    expect(saver.state.status).toBe("unsaved");
  });

  it("飛んでいた保存の結果で状態を戻さない", async () => {
    stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    const saving = saver.saveNow();
    saver.detach();
    await saving;

    // 新しく書き始めた側から見れば、まだ一度も保存していない。
    expect(saver.state.status).toBe("unsaved");
    expect(saver.state.gist).toBeNull();
  });
});

describe("Gist が消えて凍結したとき (ADR 0026)", () => {
  const deleted = () =>
    Response.json(
      { error: "gist_deleted", message: "この作品はもう編集できません" },
      { status: 409 }
    );

  it("保存が gist_deleted で断られたら凍結し、知らせる", async () => {
    stubApi({ put: deleted });
    const frozen: number[] = [];
    const saver = new SketchSaver({
      getFiles: () => FILES,
      onState: () => {},
      onFrozen: () => frozen.push(1),
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    expect(saver.state.status).toBe("frozen");
    expect(saver.frozen).toBe(true);
    // もう存在しない Gist へのリンクを出させない。
    expect(saver.state.gist).toBeNull();
    expect(frozen).toEqual([1]);
  });

  it("ほかの 409 では凍結しない", async () => {
    stubApi({
      put: () =>
        Response.json(
          {
            error: "already_attached",
            message: "別のタブで先に保存されました",
          },
          { status: 409 }
        ),
    });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    expect(saver.state.status).toBe("error");
  });

  it("凍結した後は自動保存も明示の保存も送らない", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.freeze();

    saver.markDirty();
    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();
    await saver.saveNow();

    expect(calls).toEqual([]);
    // 変更が来ても「未保存」に言い直さない (どこにも保存しないので)。
    expect(saver.state.status).toBe("frozen");
  });

  it("予約していた自動保存は凍結した作品へ飛ばない", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    saver.scheduleSave(FILES);

    saver.freeze();
    await vi.runAllTimersAsync();

    expect(calls).toEqual([]);
  });

  it("飛んでいた保存の結果で保存済みに戻さない", async () => {
    stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    const saving = saver.saveNow();
    saver.freeze();
    await saving;

    expect(saver.state.status).toBe("frozen");
  });

  it("新しいスケッチとして始め直すと、別の作品として保存できる", async () => {
    const calls = stubApi({
      create: () =>
        Response.json({ sketch: { id: "SKETCH1111111111" } }, { status: 201 }),
    });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.freeze();

    saver.detach();
    await saver.saveNow({
      title: "波紋 (続き)",
      visibility: "public",
    });

    // 凍結した作品には触れず、器から作り直す。
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /api/sketches",
      "PUT /api/sketches/SKETCH1111111111/files",
    ]);
    expect(saver.state.sketchId).toBe("SKETCH1111111111");
    expect(saver.state.status).toBe("saved");
  });
});

describe("GitHub の認証が切れて断られたとき (#1264)", () => {
  const MESSAGE = "GitHub の認証が切れました。ログインし直してください";
  const signedOut = () =>
    Response.json({ error: "github_auth", message: MESSAGE }, { status: 401 });

  function createLoginSaver(sketchId: string | null): {
    saver: SketchSaver;
    asked: { explicit: boolean; message: string }[];
  } {
    const asked: { explicit: boolean; message: string }[] = [];
    const saver = new SketchSaver({
      getFiles: () => FILES,
      onState: () => {},
      onLoginRequired: (message, explicit) => asked.push({ explicit, message }),
      sketchId,
    });
    return { saver, asked };
  }

  it("初回の保存で断られたら、明示の保存として知らせて変更を残す", async () => {
    stubApi({ put: signedOut });
    const { saver, asked } = createLoginSaver(null);

    await saver.saveNow({ title: "波紋", visibility: "unlisted" });

    expect(asked).toEqual([{ explicit: true, message: MESSAGE }]);
    expect(saver.state.status).toBe("error");
    expect(saver.hasUnsentChanges).toBe(true);
  });

  it("p5stage のセッションが切れて器を作れないときも知らせる", async () => {
    stubApi({
      create: () => Response.json({ error: "unauthorized" }, { status: 401 }),
    });
    const { saver, asked } = createLoginSaver(null);

    await saver.saveNow({ title: "波紋", visibility: "unlisted" });

    expect(asked).toEqual([
      {
        explicit: true,
        message: "ログインが切れました。ログインし直してください",
      },
    ]);
  });

  it("自動保存では次に保存できるまで 1 回だけ、明示の保存では毎回知らせる", async () => {
    let refuse = true;
    stubApi({
      put: () => (refuse ? signedOut() : Response.json({ gist: GIST })),
    });
    const { saver, asked } = createLoginSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    const run = async (code: string) => {
      saver.markDirty();
      saver.scheduleSave({ ...FILES, "sketch.js": code });
      await vi.runAllTimersAsync();
    };
    const kinds = () => asked.map((call) => call.explicit);

    await run("// 1");
    await run("// 2");
    expect(kinds()).toEqual([false]);

    await saver.saveNow();
    await saver.saveNow();
    expect(kinds()).toEqual([false, true, true]);
    // 押した保存が列に残っていても、その後の自動保存を明示の保存と取り違えない。
    await run("// 3");
    expect(kinds()).toEqual([false, true, true]);

    // ログインし直して保存できたら、次に切れたときにまた知らせる。
    refuse = false;
    await saver.saveNow();
    expect(saver.state.status).toBe("saved");
    refuse = true;
    await run("// 4");
    expect(kinds()).toEqual([false, true, true, false]);
  });
});

describe("利用規約への同意が要ると断られたとき (#290)", () => {
  const termsRequired = () =>
    Response.json(
      {
        error: "terms_required",
        message: "利用規約への同意が必要です",
        version: "2027-01-15",
      },
      { status: 403 }
    );

  function createTermsSaver(sketchId: string | null): {
    saver: SketchSaver;
    asked: string[];
  } {
    const asked: string[] = [];
    const saver = new SketchSaver({
      getFiles: () => FILES,
      onState: () => {},
      onTermsRequired: (version) => asked.push(version),
      sketchId,
    });
    return { saver, asked };
  }

  it("初回の保存 (器を作る) で断られたら、版を知らせて error にする", async () => {
    const calls = stubApi({ create: termsRequired });
    const { saver, asked } = createTermsSaver(null);

    await saver.saveNow({
      title: "波紋",
      visibility: "public",
    });

    expect(asked).toEqual(["2027-01-15"]);
    expect(saver.state.status).toBe("error");
    expect(saver.state.message).toBe("利用規約への同意が必要です");
    // 器ができていないので中身は送らない。送れなかった変更は残る。
    expect(calls.map((call) => call.method)).toEqual(["POST"]);
    expect(saver.hasUnsentChanges).toBe(true);
  });

  it("保存済みの作品への書き込みで断られても、版を知らせて error にする", async () => {
    stubApi({ put: termsRequired });
    const { saver, asked } = createTermsSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    expect(asked).toEqual(["2027-01-15"]);
    expect(saver.state.status).toBe("error");
    expect(saver.hasUnsentChanges).toBe(true);
    // 凍結とは別物。同意すれば同じ作品へ保存を続けられる。
    expect(saver.frozen).toBe(false);
  });

  it("断られた後は自動保存を送らず、明示の保存でやり直せる", async () => {
    let refuse = true;
    const calls = stubApi({
      put: () => (refuse ? termsRequired() : Response.json({ gist: GIST })),
    });
    const { saver, asked } = createTermsSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    await saver.saveNow();

    // 実行のたびに断られに行って、ダイアログを出し直させない。
    saver.markDirty();
    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(1);
    expect(asked).toHaveLength(1);

    // 同意した後のやり直し。
    refuse = false;
    await saver.saveNow();
    expect(calls).toHaveLength(2);
    expect(saver.state.status).toBe("saved");

    // やり直しが通ったら、自動保存も戻る。
    saver.markDirty();
    saver.scheduleSave({ ...FILES, "sketch.js": "// changed" });
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(3);
  });

  it("版の無い terms_required は、ふつうの失敗として扱う", async () => {
    stubApi({
      put: () =>
        Response.json(
          { error: "terms_required", message: "利用規約への同意が必要です" },
          { status: 403 }
        ),
    });
    const { saver, asked } = createTermsSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    // 何の版に同意するか分からないので尋ねない。
    expect(asked).toEqual([]);
    expect(saver.state.status).toBe("error");
  });
});

describe("編集元の版 (#664)", () => {
  const conflict =
    (currentRevision = "beef5678") =>
    () =>
      Response.json(
        {
          error: "revision_conflict",
          message: "別のタブか GitHub で、この作品が先に保存されました",
          currentRevision,
        },
        { status: 409 }
      );

  function createConflictSaver(sketchId: string): {
    saver: SketchSaver;
    conflicts: string[];
  } {
    const conflicts: string[] = [];
    const saver = new SketchSaver({
      getFiles: () => FILES,
      onState: () => {},
      onConflict: (revision) => conflicts.push(revision),
      sketchId,
    });
    return { saver, conflicts };
  }

  it("保存済みの作品への明示の保存は、編集元の版と急ぎの印を添えて送る", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    // 急ぎの印 (#1017): Gist へ後から送る作品で、間隔を待たずに送ってもらう。
    expect(calls[0]?.body).toEqual({
      files: FILES,
      baseRevision: GIST.revision,
      saveId: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      ageMs: expect.any(Number) as unknown,
      urgent: true,
    });
  });

  it("保存が着地したら、次はその版を編集元にする", async () => {
    let revision = 0;
    const calls = stubApi({
      put: () => {
        revision += 1;
        return Response.json({ gist: { ...GIST, revision: `rev${revision}` } });
      },
    });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    await saver.saveNow();
    saver.markDirty();
    await saver.saveNow();

    expect(
      calls.map((call) => (call.body as { baseRevision?: string }).baseRevision)
    ).toEqual([GIST.revision, "rev1"]);
  });

  it("開いた中身と、保存で送った中身を編集元の中身として持つ", async () => {
    stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    const opened = { "index.html": "<html>", "sketch.js": "// opened" };
    saver.adopt("SKETCH0000000000", GIST, opened);
    expect(saver.baseFiles).toEqual(opened);

    saver.markDirty();
    await saver.saveNow();
    expect(saver.baseFiles).toEqual(FILES);

    saver.detach();
    expect(saver.baseFiles).toBeNull();
  });

  it("版が食い違うと断られたら、手元を未送信のまま残して知らせる", async () => {
    stubApi({ put: conflict("beef5678") });
    const { saver, conflicts } = createConflictSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    expect(conflicts).toEqual(["beef5678"]);
    expect(saver.state.status).toBe("error");
    expect(saver.state.message).toContain("先に保存されました");
    expect(saver.hasUnsentChanges).toBe(true);
    expect(saver.conflicted).toBe(true);
  });

  it("断られた後は自動保存を送らない (同じ版を何度送っても断られる)", async () => {
    const calls = stubApi({ put: conflict() });
    const { saver } = createConflictSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    await saver.saveNow();

    saver.markDirty();
    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(1);
  });

  it("最新の版に合わせ直すと、その版を編集元にして送れるようになる", async () => {
    let refuse = true;
    const calls = stubApi({
      put: () =>
        refuse ? conflict("beef5678")() : Response.json({ gist: GIST }),
    });
    const { saver } = createConflictSaver("SKETCH0000000000");
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    await saver.saveNow();

    const latest = { ...FILES, "added.js": "// other tab" };
    saver.rebase("beef5678", latest);
    refuse = false;

    expect(saver.conflicted).toBe(false);
    expect(saver.baseFiles).toEqual(latest);
    expect(saver.state.status).toBe("dirty");
    // 合わせた中身はまだ送っていない。自動保存も戻る。
    saver.scheduleSave(FILES);
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ baseRevision: "beef5678" });
  });
});

describe("断られた自動保存の送り直し (#664 / #665)", () => {
  it("合わせるものが無ければ、断られた実行の中身をそのまま送り直す", async () => {
    let refuse = true;
    const calls = stubApi({
      put: () =>
        refuse
          ? Response.json(
              {
                error: "revision_conflict",
                message: "先に保存されました",
                currentRevision: "beef5678",
              },
              { status: 409 }
            )
          : Response.json({ gist: GIST }),
    });
    const run = { ...FILES, "sketch.js": "// ran" };
    let current: Record<string, string> = FILES;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST, FILES);
    current = run;
    saver.markDirty();
    saver.scheduleSave(run);
    // 実行の後に打った (まだ動かしていない)。
    current = { ...FILES, "sketch.js": "// typed" };
    saver.markDirty();
    await vi.runAllTimersAsync();
    expect(saver.conflicted).toBe(true);

    refuse = false;
    saver.rebase("beef5678", FILES, true);
    await saver.resend();

    expect(calls).toHaveLength(2);
    // 断られた保存は受け取られていないので、同じ ID のままでよい (#1228)。
    expect(calls[1]?.body).toEqual({
      files: run,
      baseRevision: "beef5678",
      saveId: (calls[0]?.body as { saveId: string }).saveId,
      ageMs: expect.any(Number) as unknown,
    });
    expect(saver.hasUnsentChanges).toBe(true);
  });
});

describe("GitHub のレート制限で断られたとき (#705)", () => {
  const ID = "SKETCH0000000000";
  const RUN_A = { ...FILES, "sketch.js": "// A" };
  const RUN_B = { ...FILES, "sketch.js": "// B" };
  const TYPED = { ...FILES, "sketch.js": "// typed" };

  const refusal = (retryAfter?: string) =>
    Response.json(
      { error: "github_rate_limit", message: "制限中" },
      {
        status: 429,
        headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter },
      }
    );

  /** 中身を差し替えられる saver と、断るかどうかを切り替えられる API。 */
  function setup(retryAfter?: string) {
    const api = { refuse: true };
    const calls = stubApi({
      put: () =>
        api.refuse ? refusal(retryAfter) : Response.json({ gist: GIST }),
    });
    let current: Record<string, string> = FILES;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: ID,
    });
    const edit = (files: Record<string, string>) => {
      current = files;
      saver.markDirty();
    };
    const run = (files: Record<string, string>) => {
      edit(files);
      saver.scheduleSave(files);
    };
    return { api, calls, saver, edit, run };
  }

  it("明けるまでは実行しても送らず、明けたら最後の実行の中身を 1 回だけ送る", async () => {
    const { api, calls, saver, edit, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(calls).toHaveLength(1);
    expect(saver.state.status).toBe("error");
    expect(saver.state.message).toContain("自動で保存します");

    api.refuse = false;
    for (const files of [RUN_A, RUN_B]) {
      run(files);
      await vi.advanceTimersByTimeAsync(10_000);
    }
    // 最後の実行の後に打っただけの中身は送らない (#665)。
    edit(TYPED);
    await vi.advanceTimersByTimeAsync(69_000);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ files: RUN_B });
    expect(saver.state.status).toBe("dirty");
    expect(saver.hasUnsentChanges).toBe(true);

    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toHaveLength(2);
  });

  it("待っている間に何もしなくても、断られた中身を明けたら送る", async () => {
    const { api, calls, saver, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);

    api.refuse = false;
    // ページが隠れると予約は捨てられるが、待ちの明けの送信は残る。
    saver.leave();
    await vi.advanceTimersByTimeAsync(90_000);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ files: RUN_A });
    expect(saver.state.status).toBe("saved");
  });

  it("明けるのと次の実行の待ちが重なっても、2 回送らない", async () => {
    const { api, calls, saver, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);

    api.refuse = false;
    await vi.advanceTimersByTimeAsync(89_500);
    run(RUN_B);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ files: RUN_B });
  });

  it("保存を押しても送らず、押した時点の中身を明けたら送る", async () => {
    const { api, calls, saver, edit, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);

    api.refuse = false;
    edit(TYPED);
    await saver.saveNow();
    await saver.saveNow();
    expect(calls).toHaveLength(1);
    expect(saver.state.status).toBe("error");

    await vi.advanceTimersByTimeAsync(90_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ files: TYPED });
    expect(saver.hasUnsentChanges).toBe(false);
  });

  it("送っている間に押された保存も、断られたら明けてから送る", async () => {
    const { api, calls, saver, edit, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    vi.advanceTimersByTime(1_500);
    edit(TYPED);
    const pressed = saver.saveNow();
    await pressed;
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    api.refuse = false;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ files: TYPED });
  });

  it("Retry-After が無ければ 1 分待つ", async () => {
    const { api, calls, saver, run } = setup();
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);

    api.refuse = false;
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
  });

  it("続けて断られたら待ちを倍に延ばし、通ったら元に戻す", async () => {
    const { api, calls, saver, run } = setup("60");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(2);
    // 2 度目は 120 秒。
    await vi.advanceTimersByTimeAsync(119_000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(3);
    // 3 度目は 240 秒。ここで通る。
    api.refuse = false;
    await vi.advanceTimersByTimeAsync(240_000);
    expect(calls).toHaveLength(4);
    expect(saver.state.status).toBe("saved");

    api.refuse = true;
    run(RUN_B);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(6);
  });

  it("延ばすのは 1 時間まで", async () => {
    const { calls, saver, run } = setup("3000");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(3_000_000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3_599_000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(3);
  });

  it("GitHub が 1 時間より長く待てと言えば、それに従う", async () => {
    const { calls, saver, run } = setup("7200");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(7_199_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
  });

  it("別の作品へ切り替えたら前の中身は送らず、待ちは続ける", async () => {
    const { api, calls, saver, edit, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);

    api.refuse = false;
    saver.detach();
    expect(saver.state.status).toBe("unsaved");
    // 制限は作品ではなく利用者に掛かる。新しい作品の保存も待たせる。
    edit(TYPED);
    await saver.saveNow({ title: "新作", visibility: "public" });
    expect(calls).toHaveLength(1);
    expect(saver.state.message).toContain("もう一度押してください");

    // 初回は本人の操作でしか作らない (ADR 0010 決定 5)。
    await vi.advanceTimersByTimeAsync(90_000);
    expect(calls).toHaveLength(1);
    expect(saver.state.status).toBe("unsaved");

    await saver.saveNow({ title: "新作", visibility: "public" });
    expect(calls.map((call) => call.method)).toEqual(["PUT", "POST", "PUT"]);
    expect(calls[2]?.body).toEqual({ files: TYPED });
  });

  it("断られる前に別の作品へ切り替えていても、待ちは覚える", async () => {
    const { api, calls, saver, edit } = setup("90");
    saver.adopt(ID, GIST, FILES);
    edit(RUN_A);
    const saving = saver.saveNow();
    saver.detach();
    await saving;
    // 前の作品の失敗を、今の作品の状態にしない。
    expect(saver.state.status).toBe("unsaved");

    api.refuse = false;
    edit(TYPED);
    await saver.saveNow({ title: "新作", visibility: "public" });
    expect(calls).toHaveLength(1);
  });

  it("待っている間に保存済みの中身へ戻したら、明けても送らない", async () => {
    const { api, calls, saver, run } = setup("90");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);

    api.refuse = false;
    run(FILES);
    await vi.advanceTimersByTimeAsync(90_000);

    expect(calls).toHaveLength(1);
    // 「自動で保存します」と言ったまま残さない。
    expect(saver.state.status).toBe("dirty");
  });
});

describe("利用者ごとの保存の上限で断られたとき (#960)", () => {
  const ID = "SKETCH0000000000";
  const RUN_A = { ...FILES, "sketch.js": "// A" };
  const RUN_B = { ...FILES, "sketch.js": "// B" };

  const refusal = (retryAfter: string) =>
    Response.json(
      { error: "save_rate_limit", message: "上限" },
      { status: 429, headers: { "Retry-After": retryAfter } }
    );

  function setup(retryAfter: string) {
    const api = { refuse: true };
    const calls = stubApi({
      put: () =>
        api.refuse ? refusal(retryAfter) : Response.json({ gist: GIST }),
    });
    let current: Record<string, string> = FILES;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: ID,
    });
    const run = (files: Record<string, string>) => {
      current = files;
      saver.markDirty();
      saver.scheduleSave(files);
    };
    return { api, calls, saver, run };
  }

  it("上限に達したことと再開の目安を知らせ、空いたら最後の実行を 1 回送る", async () => {
    vi.setSystemTime(new Date(2026, 11, 16, 10, 0, 0));
    const { api, calls, saver, run } = setup("200");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(saver.state.status).toBe("error");
    expect(saver.state.message).toBe(
      // 再開の目安は分に切り上げる (10:03:20 → 10:04)。
      `保存の回数が 1 時間あたりの上限 (360 回) に達しました。${formatSavedAt(
        new Date(2026, 11, 16, 10, 4, 0).getTime()
      )} を過ぎたら自動で保存します`
    );

    api.refuse = false;
    run(RUN_B);
    await vi.advanceTimersByTimeAsync(199_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ files: RUN_B });
    expect(saver.state.status).toBe("saved");
  });

  it("続けて断られても待ちを延ばさない (空く時刻はサーバーが数えている)", async () => {
    const { calls, saver, run } = setup("30");
    saver.adopt(ID, GIST, FILES);
    run(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    for (let refused = 2; refused <= 4; refused += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(calls).toHaveLength(refused);
    }
  });

  it("上限で待った後の GitHub の制限は、倍々に延ばす数を持ち越さない", async () => {
    const api = { mode: "quota" as "quota" | "github" | "ok" };
    const calls = stubApi({
      put: () => {
        if (api.mode === "quota") return refusal("30");
        if (api.mode === "github")
          return Response.json(
            { error: "github_rate_limit", message: "制限中" },
            { status: 429, headers: { "Retry-After": "60" } }
          );
        return Response.json({ gist: GIST });
      },
    });
    const saver = new SketchSaver({
      getFiles: () => RUN_A,
      onState: () => {},
      sketchId: ID,
    });
    saver.adopt(ID, GIST, FILES);
    saver.markDirty();
    saver.scheduleSave(RUN_A);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(2);

    api.mode = "github";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(3);
    expect(saver.state.message).toContain("GitHub の利用制限に達しました");
    // GitHub の初回の拒否なので、延ばさずに 60 秒。
    api.mode = "ok";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(4);
    expect(saver.state.status).toBe("saved");
  });
});

describe("着地を待つ (#854 — 更新の札で読み直す前)", () => {
  it("走っている保存と、保存中に押された明示の保存の着地まで待つ", async () => {
    vi.useRealTimers();
    const releases: (() => void)[] = [];
    let puts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            puts += 1;
            releases.push(() => resolve(Response.json({ gist: GIST })));
          })
      )
    );
    let current: Record<string, string> = FILES;
    const saver = new SketchSaver({
      getFiles: () => current,
      onState: () => {},
      sketchId: "SKETCH0000000000",
    });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    void saver.saveNow();
    current = { ...FILES, "sketch.js": "// typed" };
    saver.markDirty();
    void saver.saveNow();

    let settled = false;
    void saver.settled().then(() => {
      settled = true;
    });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    await tick();
    expect(puts).toBe(1);
    releases.shift()?.();
    await tick();
    // 1 本目が着地しても、続けて送る 2 本目の着地まで待つ。
    expect(puts).toBe(2);
    expect(settled).toBe(false);
    releases.shift()?.();
    await tick();
    expect(settled).toBe(true);
    expect(saver.hasUnsentChanges).toBe(false);
  });

  it("走っている保存が無ければすぐに返る", async () => {
    stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    await expect(saver.settled()).resolves.toBeUndefined();
  });
});

/**
 * 本番の更新をまたいだ画面が受けうる答え (#833 / ADR 0158)。
 *
 * 開いたままの画面は、更新の後に新しい API へ送る。保存できたと言ってよいのは、画面が読む
 * 版 (`gist` の id・url・revision — E2E の `deploy-compat.spec.ts` が今の API の応答に
 * あることを見る) が読めたときだけ。言うと下書きが消えるので、それ以外を保存できたと
 * 取り違えると、何も書けていないのに手元の変更が画面にしか残らなくなる。
 */
describe("本番の更新をまたぐ応答 (#833)", () => {
  async function saveWith(answer: () => Response): Promise<SketchSaver> {
    stubApi({ put: answer });
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();
    await saver.saveNow();
    return saver;
  }

  it("画面が読む値だけの応答でも、保存できた版として受ける", async () => {
    const saver = await saveWith(() =>
      Response.json({
        gist: { id: GIST.id, url: GIST.url, revision: "next5678" },
        // 画面が知らない値が増えていても構わない。
        published: true,
        unknown: { added: "later" },
      })
    );

    expect(saver.state.status).toBe("saved");
    expect(saver.state.gist?.revision).toBe("next5678");
    expect(saver.hasUnsentChanges).toBe(false);
  });

  it.each([
    ["版の無い 2xx", () => Response.json({ ok: true })],
    ["版の形が違う 2xx", () => Response.json({ gist: { id: GIST.id } })],
    ["空の 2xx", () => new Response(null, { status: 204 })],
    [
      "HTML の 2xx",
      () =>
        new Response("<!doctype html><p>メンテナンス中</p>", {
          headers: { "Content-Type": "text/html" },
        }),
    ],
  ])(
    "%s を保存できたとは言わず、読み直しを勧めて手元の変更を残す",
    async (_, answer) => {
      const saver = await saveWith(answer);

      expect(saver.state.status).toBe("error");
      expect(saver.hasUnsentChanges).toBe(true);
      // 編集元の版は動かさない。本当は書けていたなら、次の保存が食い違いとして断られ合わせ直せる。
      expect(saver.state.gist?.revision).toBe(GIST.revision);
      expect(saver.state.savedFiles).toBeNull();
    }
  );

  it("版の無い 2xx では、読み直しを勧める", async () => {
    const saver = await saveWith(() => Response.json({}));

    expect(saver.state.message).toBe(UNCONFIRMED_SAVE_MESSAGE);
    expect(saver.state.message).toContain("下書き");
  });

  it.each([
    [
      "古い画面を断る 4xx (読み直しを勧める文言つき)",
      () =>
        Response.json(
          {
            error: "revision_required",
            message:
              "エディタが古いままです。ページを読み込み直してください (編集は下書きに残っています)",
          },
          { status: 400 }
        ),
      "エディタが古いまま",
    ],
    [
      "エンドポイントが無くなった 404 (HTML)",
      () =>
        new Response("<!doctype html>", {
          status: 404,
          headers: { "Content-Type": "text/html" },
        }),
      "(404)",
    ],
    ["入れ替えの途中の 503", () => new Response("", { status: 503 }), "(503)"],
  ])("%s は失敗として文言を出し、手元の変更を残す", async (_, answer, said) => {
    const saver = await saveWith(answer);

    expect(saver.state.status).toBe("error");
    expect(saver.state.message).toContain(said);
    expect(saver.hasUnsentChanges).toBe(true);
    expect(saver.state.gist?.revision).toBe(GIST.revision);
  });
});

describe("Gist へ後から送る作品の同期の様子 (#1041)", () => {
  const SKETCH = "SKETCH0000000000";
  const SAVED = { ...GIST, revision: "a".repeat(40) };
  const view = (pending: number, extra: object = {}) => ({
    pending,
    stopped: null,
    signedOut: false,
    ...extra,
  });

  type Answer = () => Response | Promise<Response>;

  /** 保存の応答と、確かめ直し (`/sync`) の答えを順に返す。呼ばれた URL と時刻を残す。 */
  function stubSync(options: { put?: Answer; checks?: Answer[] }): {
    readonly checks: { url: string; at: number }[];
  } {
    const checks: { url: string; at: number }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/sync")) {
          const answer = options.checks?.[checks.length];
          checks.push({ url, at: Date.now() });
          if (answer === undefined) return new Response("", { status: 500 });
          return answer();
        }
        return options.put?.() ?? Response.json({ gist: SAVED, sync: view(1) });
      })
    );
    return { checks };
  }

  function openedSaver() {
    const created = createSaver({ sketchId: SKETCH });
    created.saver.adopt(SKETCH, GIST);
    created.saver.markDirty();
    return created;
  }

  it("一時的に届かなくても描き直さず、届いたら確かめ直しをやめる (#1188)", async () => {
    const { checks } = stubSync({
      put: () => Response.json({ gist: SAVED, sync: view(3) }),
      checks: [
        () => Response.json({ sync: view(3) }),
        () => new Response("", { status: 503 }),
        () => Response.json({ sync: view(1) }),
        () => Response.json({ sync: view(0) }),
      ],
    });
    const { saver, states } = openedSaver();
    const start = Date.now();

    await saver.saveNow();
    expect(saver.state.sync).toEqual(view(3));
    const drawn = states.length;

    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS * 3);
    // 届いたかは聞かない (作者に言わない)。
    expect(checks[0]).toEqual({
      url: `/api/sketches/${SKETCH}/sync`,
      at: start + SYNC_CHECK_FIRST_MS,
    });
    expect(checks).toHaveLength(4);
    expect(saver.state.sync).toEqual(view(0));
    // 待てば届く間も届いた後も、状態を出し直さない (読み上げが同じ文を言い直さない)。
    expect(states).toHaveLength(drawn);
    expect(saver.state.status).toBe("saved");
  });

  it.each([
    ["止まった", { stopped: "diverged" }],
    ["トークンを断られた", { signedOut: true }],
  ])(
    "最後の保存の後に%sことを、次の保存を待たずに知らせ、そこで確かめ直しをやめる",
    async (_, extra) => {
      const { checks } = stubSync({
        checks: [() => Response.json({ sync: view(1, extra) })],
      });
      const { saver, states } = openedSaver();
      await saver.saveNow();
      const drawn = states.length;

      await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS);
      expect(states).toHaveLength(drawn + 1);
      expect(states.at(-1)?.sync).toEqual(view(1, extra));
      expect(states.at(-1)?.status).toBe("saved");
      expect(checks).toHaveLength(1);
    }
  );

  it("自動保存の版も倍々の間隔で確かめ、未同期が 0 になったらやめる", async () => {
    const { checks } = stubSync({
      put: () => Response.json({ gist: SAVED, sync: view(2) }),
      checks: [
        () => Response.json({ sync: view(1) }),
        () => Response.json({ sync: view(0) }),
      ],
    });
    const { saver } = openedSaver();
    saver.scheduleSave(FILES);
    await vi.advanceTimersByTimeAsync(1500);
    const saved = Date.now();
    expect(saver.state.sync).toEqual(view(2));

    await vi.advanceTimersByTimeAsync(SYNC_CHECK_FIRST_MS * 3);
    expect(checks.map((check) => check.at - saved)).toEqual([
      SYNC_CHECK_FIRST_MS,
      SYNC_CHECK_FIRST_MS * 3,
    ]);
    expect(saver.state.sync).toEqual(view(0));

    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS * 2);
    expect(checks).toHaveLength(2);
  });

  it("確かめ直す間隔は上限で止める", () => {
    expect(nextSyncCheckDelay(SYNC_CHECK_FIRST_MS)).toBe(
      SYNC_CHECK_FIRST_MS * 2
    );
    expect(nextSyncCheckDelay(SYNC_CHECK_MAX_MS)).toBe(SYNC_CHECK_MAX_MS);
  });

  it("未同期 0 版で着いた保存は確かめ直さない (境界)", async () => {
    const { checks } = stubSync({
      put: () => Response.json({ gist: SAVED, sync: view(0) }),
    });
    const { saver } = openedSaver();

    await saver.saveNow();
    expect(saver.state.sync).toEqual(view(0));
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS);
    expect(checks).toHaveLength(0);
  });

  it.each([
    ["送るのを止めた", { stopped: "diverged" }],
    ["トークンを断られた", { signedOut: true }],
  ])(
    "%s なら、作者が手を打つまで変わらないので確かめ直さない",
    async (_, extra) => {
      const { checks } = stubSync({
        put: () => Response.json({ gist: SAVED, sync: view(2, extra) }),
      });
      const { saver } = openedSaver();

      await saver.saveNow();
      expect(saver.state.sync).toEqual(view(2, extra));
      await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS);
      expect(checks).toHaveLength(0);
    }
  );

  it("確かめ直しは、5xx と通信の失敗なら間隔を延ばして続け、4xx でやめる", async () => {
    const { checks } = stubSync({
      checks: [
        () => new Response("", { status: 503 }),
        () => Promise.reject(new TypeError("Failed to fetch")),
        () => Response.json({ error: "not_found" }, { status: 404 }),
      ],
    });
    const { saver } = openedSaver();
    await saver.saveNow();
    const saved = Date.now();

    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS * 3);
    expect(checks.map((check) => check.at - saved)).toEqual([
      SYNC_CHECK_FIRST_MS,
      SYNC_CHECK_FIRST_MS * 3,
      SYNC_CHECK_FIRST_MS * 7,
    ]);
    // 確かめられなかった間は、最後に分かった様子のまま。
    expect(saver.state.sync).toEqual(view(1));
  });

  it("sync の無い応答 (PATCH の経路・前の版のサーバー) では何も持たず、確かめ直さない", async () => {
    const { checks } = stubSync({
      put: () => Response.json({ gist: SAVED }),
    });
    const { saver } = openedSaver();

    await saver.saveNow();
    expect(saver.state.status).toBe("saved");
    expect(saver.state.sync).toBeNull();
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS);
    expect(checks).toHaveLength(0);
  });

  it.each([
    ["数でない", { pending: "3", stopped: null, signedOut: false }],
    ["負の数", { pending: -1, stopped: null, signedOut: false }],
    ["null", null],
  ])("形の違う sync (%s) は分からないものとして持たない", async (_, sync) => {
    stubSync({ put: () => Response.json({ gist: SAVED, sync }) });
    const { saver } = openedSaver();

    await saver.saveNow();
    expect(saver.state.status).toBe("saved");
    expect(saver.state.sync).toBeNull();
  });

  it("開いた時点の様子を受けて確かめ直し、切り離したら前の作品を確かめ直さない", async () => {
    const { checks } = stubSync({
      checks: [() => Response.json({ sync: view(2) })],
    });
    const { saver } = createSaver({ sketchId: SKETCH });
    saver.adopt(SKETCH, GIST, null, view(3));
    expect(saver.state.sync).toEqual(view(3));

    await vi.advanceTimersByTimeAsync(SYNC_CHECK_FIRST_MS);
    expect(saver.state.sync?.pending).toBe(2);

    saver.detach();
    expect(saver.state.sync).toBeNull();
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS * 2);
    expect(checks).toHaveLength(1);
  });

  it("凍結したら同期の様子を下ろし、確かめ直さない", async () => {
    const { checks } = stubSync({});
    const { saver } = createSaver({ sketchId: SKETCH });
    saver.adopt(SKETCH, GIST, null, view(3));
    saver.freeze();

    expect(saver.state.sync).toBeNull();
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_MAX_MS);
    expect(checks).toHaveLength(0);
  });

  it("確かめ直しの答えを待つ間に保存が着いたら、古い答えで書き戻さない", async () => {
    let release: (response: Response) => void = () => {};
    let puts = 0;
    stubSync({
      put: () => {
        puts += 1;
        return Response.json({
          gist: { ...SAVED, revision: String(puts).repeat(40) },
          sync: view(puts),
        });
      },
      checks: [
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ],
    });
    const { saver } = openedSaver();
    await saver.saveNow();
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_FIRST_MS);

    saver.markDirty();
    await saver.saveNow();
    release(Response.json({ sync: view(0) }));
    await vi.advanceTimersByTimeAsync(0);

    expect(saver.state.sync).toEqual(view(2));
  });

  it("確かめ直しが失敗する間に保存が着いたら、確かめ直しを二重に予約しない", async () => {
    let release: (response: Response) => void = () => {};
    const { checks } = stubSync({
      checks: [
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ],
    });
    const { saver } = openedSaver();
    await saver.saveNow();
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_FIRST_MS);
    expect(checks).toHaveLength(1);

    saver.markDirty();
    await saver.saveNow();
    release(new Response("", { status: 503 }));
    // 着いた保存が予約した 1 回だけ。その答え (503) の次は、間隔を倍にした後。
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_FIRST_MS * 2);
    expect(checks).toHaveLength(2);
  });

  it("確かめ直しの答えの本文を読む間に保存が着いても、古い答えで書き戻さない", async () => {
    let body: ReadableStreamDefaultController<Uint8Array> | null = null;
    let puts = 0;
    stubSync({
      put: () => {
        puts += 1;
        return Response.json({
          gist: { ...SAVED, revision: String(puts).repeat(40) },
          sync: view(puts),
        });
      },
      checks: [
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                body = controller;
              },
            }),
            { headers: { "Content-Type": "application/json" } }
          ),
      ],
    });
    const { saver } = openedSaver();
    await saver.saveNow();
    await vi.advanceTimersByTimeAsync(SYNC_CHECK_FIRST_MS);

    saver.markDirty();
    await saver.saveNow();
    const late = JSON.stringify({ sync: view(0) });
    (body as ReadableStreamDefaultController<Uint8Array> | null)?.enqueue(
      new TextEncoder().encode(late)
    );
    (body as ReadableStreamDefaultController<Uint8Array> | null)?.close();
    await vi.advanceTimersByTimeAsync(0);

    expect(saver.state.sync).toEqual(view(2));
  });

  it("書いている間 (保存の応答が続く間) は確かめ直さない", async () => {
    const { checks } = stubSync({
      put: () => Response.json({ gist: SAVED, sync: view(1) }),
    });
    const { saver } = openedSaver();
    for (let i = 0; i < 10; i += 1) {
      saver.scheduleSave({ ...FILES, "sketch.js": `// ${i}` });
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(checks).toHaveLength(0);
  });
});
