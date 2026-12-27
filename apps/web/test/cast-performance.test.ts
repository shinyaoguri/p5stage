/** Cast の上演の順序・断られた理由・キー・仮想キャンバスの置き方 (#1213)。 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CastApi,
  readWorkReference,
  type Answer,
  type Program,
} from "../src/scripts/cast/cast-api";
import { fitTransform } from "../src/scripts/cast/main-window";
import {
  Performance,
  type PerformanceStage,
} from "../src/scripts/cast/performance";
import { castShortcut } from "../src/scripts/cast/shortcut";

const program = (id: string): Program => ({
  work: { id, title: id, author: "mika", visibility: "public", own: true },
  revision: "r1",
  files: {},
  assets: {},
});
const refused: Answer<Program> = {
  ok: false,
  refusal: { kind: "work", message: "映せません" },
};

/** 答えを手で返せる上演。 */
function setUp() {
  const waiting: {
    id: string;
    signal: AbortSignal;
    answer: (value: Answer<Program>) => Promise<void>;
  }[] = [];
  const stage = {
    prepare: vi.fn<PerformanceStage["prepare"]>(() => Promise.resolve(null)),
    show: vi.fn(),
    black: vi.fn(),
    end: vi.fn(),
  };
  const performance = new Performance(
    (id, signal) =>
      new Promise((resolve) => {
        waiting.push({
          id,
          signal,
          answer: async (value) => {
            resolve(value);
            for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
          },
        });
      }),
    stage,
    () => undefined
  );
  const start = async (id: string) => {
    void performance.start(id);
    await waiting.at(-1)!.answer({ ok: true, value: program(id) });
  };
  return { performance, stage, waiting, start };
}

describe("上演の順序", () => {
  it("確認が通ってから映し、差し替えも同じ道を通る", async () => {
    const { performance, stage, waiting, start } = setUp();
    void performance.start("a");
    expect(stage.show).not.toHaveBeenCalled();
    expect(performance.state).toMatchObject({ starting: "a", playing: null });
    await waiting[0]!.answer({ ok: true, value: program("a") });
    expect(performance.state).toMatchObject({
      starting: null,
      playing: { id: "a" },
    });
    await start("b");
    expect(stage.show.mock.calls.map(([shown]) => shown.work.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("差し替えを断られたら、今の映像を続ける", async () => {
    const { performance, stage, waiting, start } = setUp();
    await start("a");
    void performance.start("b");
    await waiting[1]!.answer(refused);
    expect(performance.state).toMatchObject({
      playing: { id: "a" },
      starting: null,
      refusal: { kind: "work" },
    });
    expect(stage.show).toHaveBeenCalledTimes(1);
    expect(stage.end).not.toHaveBeenCalled();
  });

  it("次を動かす所を用意できなければ、今の映像を続ける (#835)", async () => {
    const { performance, stage, start } = setUp();
    await start("a");
    const refusal = { kind: "offline", message: "つながりません" } as const;
    stage.prepare.mockResolvedValueOnce(refusal);
    await start("b");
    expect(performance.state).toMatchObject({
      playing: { id: "a" },
      starting: null,
      refusal,
    });
    expect(stage.show).toHaveBeenCalledTimes(1);
    await start("b");
    expect(performance.state).toMatchObject({
      playing: { id: "b" },
      refusal: null,
    });
  });

  it("用意を待つ間に終了したら、始めない (#835)", async () => {
    const { performance, stage, start } = setUp();
    const { promise, resolve } = Promise.withResolvers<null>();
    stage.prepare.mockReturnValueOnce(promise);
    await start("a");
    const [, signal] = stage.prepare.mock.calls[0]!;
    performance.end();
    expect(signal.aborted).toBe(true);
    resolve(null);
    await promise;
    await Promise.resolve();
    expect(stage.show).not.toHaveBeenCalled();
    expect(performance.state).toMatchObject({ playing: null, starting: null });
  });

  it("終了は答えを待たず、遅れて届いた答えでは始めない", async () => {
    const { performance, stage, waiting } = setUp();
    void performance.start("a");
    performance.end();
    expect(stage.end).toHaveBeenCalledTimes(1);
    expect(waiting[0]!.signal.aborted).toBe(true);
    await waiting[0]!.answer({ ok: true, value: program("a") });
    expect(stage.show).not.toHaveBeenCalled();
    expect(performance.state).toMatchObject({ playing: null, starting: null });
  });

  it("続けて選んだら、後の作品だけを映す", async () => {
    const { performance, stage, waiting } = setUp();
    void performance.start("a");
    void performance.start("b");
    await waiting[1]!.answer({ ok: true, value: program("b") });
    await waiting[0]!.answer({ ok: true, value: program("a") });
    expect(stage.show).toHaveBeenCalledTimes(1);
    expect(performance.state.playing?.id).toBe("b");
  });

  it("暗転は答えを待つ間も効き、差し替えても黒のまま。終了で戻る", async () => {
    const { performance, stage, start } = setUp();
    await start("a");
    void performance.start("b");
    performance.setBlack(true);
    expect(stage.black).toHaveBeenLastCalledWith(true);
    await start("b");
    expect(performance.state.black).toBe(true);
    performance.end();
    expect(performance.state.black).toBe(false);
  });
});

describe("断られた理由", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  const answer = async (response: Response | Error) => {
    vi.mocked(fetch).mockImplementation(async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    const result = await new CastApi("https://web.example").select("a");
    return result.ok ? null : result.refusal.kind;
  };
  const error = (status: number, name: string) =>
    Response.json({ error: name, message: "理由" }, { status });

  it("段階・作品・ログイン・通信を取り違えない", async () => {
    expect(await answer(error(403, "cast_unavailable"))).toBe("closed");
    expect(await answer(error(404, "work_unavailable"))).toBe("work");
    expect(await answer(error(503, "work_not_ready"))).toBe("work");
    expect(await answer(error(401, "unauthorized"))).toBe("login");
    expect(await answer(new TypeError("Failed to fetch"))).toBe("offline");
    expect(await answer(new Response("<html>", { status: 502 }))).toBe(
      "offline"
    );
    expect(await answer(error(403, "forbidden"))).toBe("offline");
  });
});

describe("作品の指定", () => {
  const web = "https://web.example";
  const id = "AlicePublicWork0";

  it("ID と、本体の作品ページの URL を読む", () => {
    for (const text of [
      id,
      ` ${id} `,
      `${web}/@alice/${id}`,
      `${web}/@alice/${id}?rev=abc#code`,
    ]) {
      expect(readWorkReference(text, web), text).toBe(id);
    }
  });

  it("よそのサイト・ほかのページ・短い値は読まない", () => {
    for (const text of [
      "",
      "short",
      `https://evil.example/@alice/${id}`,
      `${web}/stages/${id}`,
      `${web}/@alice/`,
    ]) {
      expect(readWorkReference(text, web), text).toBeNull();
    }
  });
});

describe("キー", () => {
  const key = (name: string, extra: object = {}) =>
    castShortcut({
      key: name,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
      target: { closest: () => null },
      ...extra,
    });

  it("B で暗転、Esc で編集面を閉じる", () => {
    expect(key("b")).toBe("blackout");
    expect(key("B")).toBe("blackout");
    expect(key("Escape")).toBe("close-surface");
    expect(key("a")).toBeNull();
  });

  it("修飾キー・変換中・入力欄では暗転しない", () => {
    for (const extra of [
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
      { target: { closest: () => ({}) } },
    ]) {
      expect(key("b", extra)).toBeNull();
    }
    expect(key("Escape", { target: { closest: () => ({}) } })).toBe(
      "close-surface"
    );
  });

  it("文字を打てない数値と選択の欄では暗転する", () => {
    // 数値の欄は `input` には当たり、数値を除く選択子には当たらない。
    const closest = (selector: string) =>
      /input(?!:not\(\[type="number"\]\))|select/.test(selector) ? {} : null;
    expect(key("b", { target: { closest } })).toBe("blackout");
  });
});

it("仮想キャンバスを、縦横比を保って枠の中央に収める", () => {
  expect(fitTransform(1920, 1080)).toBe("translate(0px, 0px) scale(1)");
  expect(fitTransform(960, 1080)).toBe("translate(0px, 270px) scale(0.5)");
  expect(fitTransform(1920, 540)).toBe("translate(480px, 0px) scale(0.5)");
});
