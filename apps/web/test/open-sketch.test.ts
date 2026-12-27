/**
 * 起動時に何から始めるか (Phase 2-3)。
 *
 * エディタが見るものは 3 つある — URL の作品 ID、手元の下書き、Gist に保存された
 * 中身。**別の作品の下書きを持ち込まない**ことがここの肝で、間違えると開いた作品が
 * 黙って別物に置き換わり、そのまま保存すると上書きしてしまう。
 */

import { DEFAULT_SKETCH_FILES } from "@p5stage/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SketchDraft } from "../src/scripts/draft/draft";
import {
  chooseStartingPoint,
  draftFromLeftRuns,
  draftRequestFromUrl,
  isDefaultSketch,
  keepsUnreadSketchId,
  loadSketch,
  SketchLoadError,
  sketchIdFromUrl,
} from "../src/scripts/sketch/open-sketch";

const DRAFT_FILES = {
  "index.html": "<!doctype html>",
  "sketch.js": "// 下書き",
};
const REMOTE_FILES = {
  "index.html": "<!doctype html>",
  "sketch.js": "// 保存済み",
};

function draft(
  sketchId: string | null,
  baseRevision: string | null = null
): SketchDraft {
  return {
    files: DRAFT_FILES,
    activeFile: "index.html",
    savedAt: 1,
    sketchId,
    title: "e2e-下書きの名前",
    baseRevision,
    derivedFrom: null,
  };
}

describe("sketchIdFromUrl", () => {
  it("?sketch= から読む", () => {
    expect(sketchIdFromUrl("?sketch=SKETCH0000000000")).toBe(
      "SKETCH0000000000"
    );
    expect(sketchIdFromUrl("")).toBeNull();
    expect(sketchIdFromUrl("?sketch=")).toBeNull();
  });
});

describe("chooseStartingPoint", () => {
  it("同じ作品の下書きがあれば、それを続ける", () => {
    // 下書きは保存より新しいことがある。
    const start = chooseStartingPoint({
      sketchId: "SKETCH0000000000",
      draft: draft("SKETCH0000000000"),
      remoteFiles: REMOTE_FILES,
    });

    expect(start.source).toBe("draft");
    expect(start.files).toEqual(DRAFT_FILES);
    expect(start.activeFile).toBe("index.html");
  });

  it("別の作品の下書きは持ち込まない", () => {
    const start = chooseStartingPoint({
      sketchId: "SKETCH0000000000",
      draft: draft("OTHERSKETCH00000"),
      remoteFiles: REMOTE_FILES,
    });

    expect(start.source).toBe("sketch");
    expect(start.files).toEqual(REMOTE_FILES);
  });

  it("保存済みの作品を開いたら sketch.js から見せる", () => {
    const start = chooseStartingPoint({
      sketchId: "SKETCH0000000000",
      draft: null,
      remoteFiles: REMOTE_FILES,
    });

    expect(start.activeFile).toBe("sketch.js");
  });

  it("新規は、保存前の下書きだけを引き継ぐ", () => {
    // 保存済みの作品の下書きを新規に持ち込むと、それを新しい作品として
    // 二重に保存できてしまう。
    expect(
      chooseStartingPoint({
        sketchId: null,
        draft: draft(null),
        remoteFiles: null,
      }).source
    ).toBe("draft");

    const fromOther = chooseStartingPoint({
      sketchId: null,
      draft: draft("SKETCH0000000000"),
      remoteFiles: null,
    });
    expect(fromOther.source).toBe("default");
    expect(fromOther.files).toEqual(DEFAULT_SKETCH_FILES);
  });

  it("読めなかったときは既定のテンプレートで開く", () => {
    // 開けないと、手元の下書きにしか無い変更にも触れなくなる。
    const start = chooseStartingPoint({
      sketchId: "SKETCH0000000000",
      draft: null,
      remoteFiles: null,
    });

    expect(start.source).toBe("default");
    expect(start.files).toEqual(DEFAULT_SKETCH_FILES);
  });

  describe("版の食い違い (#168)", () => {
    it("下書きを書き始めた版が今の版と同じなら、下書きから始める", () => {
      const start = chooseStartingPoint({
        sketchId: "SKETCH0000000000",
        draft: draft("SKETCH0000000000", "rev-1"),
        remoteFiles: REMOTE_FILES,
        remoteRevision: "rev-1",
      });

      expect(start.source).toBe("draft");
      expect(start.staleDraft).toBeNull();
    });

    it("作品が先に進んでいたら新しい版で開き、下書きは選ばせるために返す", () => {
      // 別の端末やライブ同期の先で進んだ。黙って上書きも捨てもしない。
      const stale = draft("SKETCH0000000000", "rev-1");
      const start = chooseStartingPoint({
        sketchId: "SKETCH0000000000",
        draft: stale,
        remoteFiles: REMOTE_FILES,
        remoteRevision: "rev-2",
      });

      expect(start.source).toBe("sketch");
      expect(start.files).toEqual(REMOTE_FILES);
      expect(start.staleDraft).toBe(stale);
    });

    it("版が分からなければ今までどおり下書きが勝つ", () => {
      // 古い形の下書き (版を持たない) と、版を読めなかった作品。
      for (const [base, remote] of [
        [null, "rev-2"],
        ["rev-1", null],
      ] as const) {
        const start = chooseStartingPoint({
          sketchId: "SKETCH0000000000",
          draft: draft("SKETCH0000000000", base),
          remoteFiles: REMOTE_FILES,
          remoteRevision: remote,
        });
        expect(start.source).toBe("draft");
        expect(start.staleDraft).toBeNull();
      }
    });

    it("作品を読めなかったときは、版が違っても下書きから始める", () => {
      // 開けないと、手元の下書きにしか無い変更にも触れなくなる。
      const start = chooseStartingPoint({
        sketchId: "SKETCH0000000000",
        draft: draft("SKETCH0000000000", "rev-1"),
        remoteFiles: null,
        remoteRevision: null,
      });

      expect(start.source).toBe("draft");
    });

    it("別の作品の下書きは、食い違いとしても返さない", () => {
      const start = chooseStartingPoint({
        sketchId: "SKETCH0000000000",
        draft: draft("OTHERSKETCH00000", "rev-1"),
        remoteFiles: REMOTE_FILES,
        remoteRevision: "rev-2",
      });

      expect(start.staleDraft).toBeNull();
    });
  });
});

/**
 * 読めなかった作品を、それでも自分の作品として採るか (#546)。
 *
 * 採ると、エディタはその id を**保存済みの自分の作品**として扱う (公開範囲・削除・
 * 保存の送り先)。他人の作品・無い作品・ログインしていないときに採ると、中身は既定の
 * テンプレートなのに作者向けの操作が出て、保存は他人の id へ送られて断られる。
 */
describe("読めなかった作品の id を採るか (#546)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function failWith(status: number): Promise<SketchLoadError> {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "断りの文言" }, { status }))
    );
    const error = await loadSketch("SKETCH0000000000").catch(
      (caught: unknown) => caught
    );
    if (!(error instanceof SketchLoadError)) throw new Error("投げていない");
    return error;
  }

  it("ログインしていない (401) なら採らない", async () => {
    const error = await failWith(401);
    expect(error.reason).toBe("unauthorized");
    expect(keepsUnreadSketchId(error.reason)).toBe(false);
  });

  it("他人の作品・無い作品 (404) なら採らない", async () => {
    const error = await failWith(404);
    expect(error.reason).toBe("not_found");
    expect(keepsUnreadSketchId(error.reason)).toBe(false);
  });

  it("サーバの失敗 (5xx) は自分の作品が一時的に読めないだけかもしれないので採る", async () => {
    const error = await failWith(503);
    expect(error.reason).toBe("unavailable");
    expect(error.message).toBe("断りの文言");
    expect(keepsUnreadSketchId(error.reason)).toBe(true);
  });

  it("届かなかった (通信の失敗) ときも採る (手元の下書きを守る)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    const error = await loadSketch("SKETCH0000000000").catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(SketchLoadError);
    expect(keepsUnreadSketchId((error as SketchLoadError).reason)).toBe(true);
  });
});

/**
 * URL が保存前の新規について求めていること (ADR 0113 / ADR 0115 決定 4)。作品の URL
 * (`?sketch=`) はエディタが先に作品を開くので、ここは作品を指していないときに使う。
 */
describe("draftRequestFromUrl", () => {
  it("`?draft=<ID>` ならその新規の続き", () => {
    expect(
      draftRequestFromUrl("?draft=0b6f6a6e-2c1d-4b8e-9f00-0123456789ab")
    ).toEqual({
      kind: "draft",
      newId: "0b6f6a6e-2c1d-4b8e-9f00-0123456789ab",
    });
  });

  it("`?new` なら下書きを戻さずに始める (置き場の ID より強い)", () => {
    expect(draftRequestFromUrl("?new")).toEqual({ kind: "fresh" });
    expect(draftRequestFromUrl("?new=")).toEqual({ kind: "fresh" });
    expect(draftRequestFromUrl("?draft=abc&new")).toEqual({ kind: "fresh" });
  });

  it("何も無い・形の崩れた ID なら、取り残しの最新を戻す", () => {
    expect(draftRequestFromUrl("")).toEqual({ kind: "latest" });
    expect(draftRequestFromUrl("?draft=")).toEqual({ kind: "latest" });
    expect(draftRequestFromUrl("?draft=../x")).toEqual({ kind: "latest" });
    expect(draftRequestFromUrl(`?draft=${"a".repeat(65)}`)).toEqual({
      kind: "latest",
    });
  });
});

/** 下書きを捨てる前に確かめるか (テンプレートから変わっていれば確かめる)。 */
describe("isDefaultSketch", () => {
  it("既定のテンプレートのままなら true", () => {
    expect(isDefaultSketch({ ...DEFAULT_SKETCH_FILES })).toBe(true);
  });

  it("中身を変えた・ファイルを足した・消したなら false", () => {
    expect(
      isDefaultSketch({ ...DEFAULT_SKETCH_FILES, "sketch.js": "// 書いた" })
    ).toBe(false);
    expect(isDefaultSketch({ ...DEFAULT_SKETCH_FILES, "util.js": "" })).toBe(
      false
    );
    const withoutCss = Object.fromEntries(
      Object.entries(DEFAULT_SKETCH_FILES).filter(
        ([name]) => name !== "style.css"
      )
    );
    expect(isDefaultSketch(withoutCss)).toBe(false);
  });
});

/** 開いた時点の同期の様子 (#1041)。Gist へ後から送る作品の応答にだけ載る。 */
describe("開く応答の同期の様子 (#1041)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function openWith(extra: object) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          gist: { id: "g", url: "https://gist.github.com/u/g", revision: "r" },
          files: REMOTE_FILES,
          truncated: [],
          sketch: { title: "作品" },
          ...extra,
        })
      )
    );
    return loadSketch("SKETCH0000000000");
  }

  it("一覧に載りきらない Gist かを読み、応答に無ければ全部読めたとみなす (#1192)", async () => {
    expect((await openWith({})).fileListIncomplete).toBe(false);
    expect(
      (await openWith({ fileListIncomplete: true })).fileListIncomplete
    ).toBe(true);
  });

  it("未同期の版の数・止めた理由・トークンを断られたかを読む", async () => {
    const opened = await openWith({
      sync: { pending: 4, stopped: "diverged", signedOut: false },
    });
    expect(opened.sync).toEqual({
      pending: 4,
      stopped: "diverged",
      signedOut: false,
    });
  });

  it("載っていない (PATCH の経路・前の版のサーバー) なら null", async () => {
    expect((await openWith({})).sync).toBeNull();
    expect((await openWith({ sync: null })).sync).toBeNull();
  });
});

describe("送り切れなかった列がある作品の手元の中身 (#1228)", () => {
  const run = (code: string, ranAt: number) => ({
    id: code,
    files: { "index.html": "<!doctype html>", "sketch.js": code },
    ranAt,
    explicit: false,
  });
  const left = {
    sketchId: "SKETCH0000000000",
    gist: { id: "gist", url: "https://gist.github.com/u/gist", revision: "r1" },
    baseFiles: null,
    held: false,
    runs: [run("// 1", 100), run("// 2", 200)],
  };
  const stored = (savedAt: number, activeFile = "index.html"): SketchDraft => ({
    files: { "index.html": "", "notes.md": "", "sketch.js": "// 打った分" },
    activeFile,
    savedAt,
    sketchId: left.sketchId,
    baseRevision: "r0",
    derivedFrom: null,
    title: "名前",
  });

  it("下書きの方が新しければ、編集元を列に合わせて下書きを採る", () => {
    expect(draftFromLeftRuns(left, stored(200))).toEqual({
      ...stored(200),
      baseRevision: "r1",
      derivedFrom: null,
    });
  });

  it("下書きが無い・古いなら、最後に実行した版を採る", () => {
    const last = {
      files: left.runs[1]!.files,
      savedAt: 200,
      sketchId: left.sketchId,
      baseRevision: "r1",
      derivedFrom: null,
    };
    expect(draftFromLeftRuns(left, null)).toEqual({
      ...last,
      activeFile: "sketch.js",
      title: null,
    });
    expect(draftFromLeftRuns(left, stored(199))).toEqual({
      ...last,
      activeFile: "index.html",
      title: "名前",
    });
    // 開いていたファイルが、その版に無い。
    expect(draftFromLeftRuns(left, stored(199, "notes.md"))?.activeFile).toBe(
      "sketch.js"
    );
  });
});
