/**
 * 保存の段取り (Phase 2-3)。
 *
 * 保存は「押したら送る」だけでは足りない。**初回は器を作ってから**送る、
 * **保存中に来た変更を落とさない**、**別の作品へ切り替えたら飛んでいる保存の結果を
 * 反映しない** — どれも取りこぼすと、静かに内容が失われる側に倒れる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SketchSaver,
  type SaveState,
} from "../src/scripts/sketch/sketch-saver";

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

  it("自動保存では作らない", () => {
    const calls = stubApi();
    const { saver } = createSaver();

    saver.markDirty();
    saver.scheduleSave();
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
    saver.scheduleSave();
    saver.scheduleSave();
    saver.scheduleSave();
    await vi.runAllTimersAsync();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("PUT");
  });

  it("変更が無ければ送らない", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);

    saver.scheduleSave();
    await vi.runAllTimersAsync();
    await saver.saveNow();

    // 同じ内容のリビジョンを積むと履歴が読みにくくなるだけ。
    expect(calls).toEqual([]);
  });

  it("保存中に来た変更は捨てずにもう一度送る", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    const saving = saver.saveNow();
    saver.markDirty();
    await saving;

    expect(calls).toHaveLength(2);
    expect(saver.state.status).toBe("saved");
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
    await saving;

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
    saver.scheduleSave();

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
    saver.scheduleSave();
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
    saver.scheduleSave();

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
    saver.scheduleSave();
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
    saver.scheduleSave();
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

  it("保存済みの作品への保存は、編集元の版を添えて送る", async () => {
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.markDirty();

    await saver.saveNow();

    expect(calls[0]?.body).toEqual({
      files: FILES,
      baseRevision: GIST.revision,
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

  it("自分のタブで名前を書いて版が進んだら、その版を編集元にする", async () => {
    // 名前の書き戻し (TitleSaver) も Gist の版を進める。進めないと自分の改名で競合する。
    const calls = stubApi();
    const { saver } = createSaver({ sketchId: "SKETCH0000000000" });
    saver.adopt("SKETCH0000000000", GIST);
    saver.advanceRevision("title0001");
    expect(saver.state.gist?.revision).toBe("title0001");
    saver.markDirty();

    await saver.saveNow();

    expect(calls[0]?.body).toMatchObject({ baseRevision: "title0001" });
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
    saver.scheduleSave();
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
    saver.scheduleSave();
    await vi.runAllTimersAsync();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ baseRevision: "beef5678" });
  });
});
