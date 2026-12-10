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
 * 開くときの応答からライセンスを読む (#289)。
 *
 * 選べる先を広く読み違えると、作品の情報で選ばせた値をサーバが断る (縛りで固定された
 * 作品に別のライセンスを選ばせる)。狭く読み違える分には変えられないだけで済むので、
 * 読めないときは「変えられる先なし」へ倒す。
 */
describe("loadSketch のライセンス", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function respondWith(sketch: unknown): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          sketch,
          tags: [],
          gist: null,
          files: null,
          truncated: [],
        })
      )
    );
  }

  it("今のライセンスと変えられる先を読む", async () => {
    respondWith({
      visibility: "public",
      license: "CC-BY-SA-4.0",
      licenseOptions: ["CC-BY-SA-4.0"],
    });

    const opened = await loadSketch("SKETCH0000000000");

    expect(opened.license).toBe("CC-BY-SA-4.0");
    expect(opened.licenseOptions).toEqual(["CC-BY-SA-4.0"]);
  });

  it("未指定は null、選べる先が空なら空のまま (未指定に固定)", async () => {
    respondWith({ visibility: "public", license: null, licenseOptions: [] });

    const opened = await loadSketch("SKETCH0000000000");

    expect(opened.license).toBeNull();
    expect(opened.licenseOptions).toEqual([]);
  });

  it("知らない識別子は落とし、並びはサーバの順でなく決まった順にする", async () => {
    respondWith({
      visibility: "public",
      license: "GPL-3.0",
      licenseOptions: ["MIT", "GPL-3.0", "CC0-1.0", "MIT", 42],
    });

    const opened = await loadSketch("SKETCH0000000000");

    // 知らない値を選べる値として出さない。今の値も未指定として読む。
    expect(opened.license).toBeNull();
    expect(opened.licenseOptions).toEqual(["CC0-1.0", "MIT"]);
  });

  it("Gist に作者自身のライセンスのファイルがあるかを読む (true のときだけ立てる)", async () => {
    respondWith({
      visibility: "public",
      license: null,
      licenseOptions: ["CC-BY-SA-4.0", "MIT"],
      authorLicenseFile: true,
    });
    expect((await loadSketch("SKETCH0000000000")).authorLicenseFile).toBe(true);

    respondWith({ visibility: "public", license: null, licenseOptions: [] });
    expect((await loadSketch("SKETCH0000000000")).authorLicenseFile).toBe(
      false
    );

    respondWith({ visibility: "public", authorLicenseFile: "yes" });
    expect((await loadSketch("SKETCH0000000000")).authorLicenseFile).toBe(
      false
    );
  });

  it("選べる先が読めなければ空 (変えさせない) に倒す", async () => {
    respondWith({ visibility: "public", license: "MIT" });

    const opened = await loadSketch("SKETCH0000000000");

    expect(opened.license).toBe("MIT");
    expect(opened.licenseOptions).toEqual([]);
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
