/**
 * 作品名の書き戻し (#41 の 3) と、続けて Gist の見出しを揃える段 (#303 / ADR 0046)。
 *
 * 名前だけを変えたときは中身の保存が走らないので、ここが Gist の見出しを書き換えないと
 * 古い名前のタイトルファイルが残り続ける。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GIST_TITLE_ERROR,
  TitleSaver,
} from "../src/scripts/sketch/title-saver";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** 呼ばれた順に応答を返す fetch。呼ばれた要求も残す。 */
function stubFetch(...responses: Response[]) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" });
      const next = responses.shift();
      if (next === undefined) throw new Error("想定より多く呼ばれました");
      return Promise.resolve(next);
    })
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TitleSaver", () => {
  it("名前を書き戻した後に Gist の見出しを揃え、進んだ版を知らせる", async () => {
    const calls = stubFetch(
      json(200, {}),
      json(200, { revision: "rev2", committedAt: 5_000 })
    );
    const onRevision = vi.fn();
    const onError = vi.fn();
    const saver = new TitleSaver({ onRevision, onError });

    saver.schedule("abc", "新しい名前");
    await saver.flush();

    expect(calls).toEqual([
      { url: "/api/sketches/abc", method: "PATCH" },
      { url: "/api/sketches/abc/gist-title", method: "POST" },
    ]);
    // 版ができた時刻も渡す (保存の応答と行き違ったときに比べる — #778)。
    expect(onRevision).toHaveBeenCalledWith("abc", "rev2", 5_000);
    expect(onError).not.toHaveBeenCalled();
  });

  it("名前を書き戻せなければ Gist には行かない", async () => {
    const calls = stubFetch(json(409, { message: "凍結" }));
    const onError = vi.fn();
    const saver = new TitleSaver({ onError });

    saver.schedule("abc", "新しい名前");
    await saver.flush();

    expect(calls).toHaveLength(1);
    expect(onError).toHaveBeenCalledWith("凍結");
  });

  it("Gist がまだ無ければ (revision が null) 版を知らせない", async () => {
    stubFetch(json(200, {}), json(200, { revision: null }));
    const onRevision = vi.fn();
    const saver = new TitleSaver({ onRevision });

    saver.schedule("abc", "新しい名前");
    await saver.flush();

    expect(onRevision).not.toHaveBeenCalled();
  });

  it("Gist に書けなければ、名前は変わったまま次の保存で揃うと伝える", async () => {
    stubFetch(json(200, {}), json(502, { error: "github" }));
    const onError = vi.fn();
    const onRevision = vi.fn();
    const saver = new TitleSaver({ onError, onRevision });

    saver.schedule("abc", "新しい名前");
    await saver.flush();

    expect(onError).toHaveBeenCalledWith(GIST_TITLE_ERROR);
    expect(onRevision).not.toHaveBeenCalled();
  });

  it("利用規約への同意が要ると断られたら黙る (次の保存が尋ねる)", async () => {
    stubFetch(json(200, {}), json(403, { error: "terms_required" }));
    const onError = vi.fn();
    const saver = new TitleSaver({ onError });

    saver.schedule("abc", "新しい名前");
    await saver.flush();

    expect(onError).not.toHaveBeenCalled();
  });
});

/**
 * 名前を PATCH で書き換える偽のサーバ。再読込で見える名前 (`title`) と、届いた名前の順を持つ。
 * `holdNextPatch` を呼ぶと、次の PATCH は `release` されるまで応答を返さない (送信中を作る)。
 */
function fakeServer(initialTitle: string) {
  const server = {
    title: initialTitle,
    patched: [] as string[],
    release: () => {},
    holdNextPatch() {
      hold = new Promise<void>((resolve) => {
        server.release = resolve;
      });
    },
  };
  let hold: Promise<void> | null = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/gist-title")) return json(200, { revision: null });
      const { title } = JSON.parse(String(init?.body)) as { title: string };
      server.patched.push(title);
      const gate = hold;
      hold = null;
      if (gate !== null) await gate;
      server.title = title;
      return json(200, {});
    })
  );
  return server;
}

describe("TitleSaver — 元の名前へ戻す (#669)", () => {
  it("A → B の改名は B が残る", async () => {
    const server = fakeServer("A");
    const saver = new TitleSaver();
    saver.markSent("abc", "A");

    saver.schedule("abc", "B");
    await saver.flush();

    expect(server.title).toBe("B");
  });

  it("B の送信を待っている間に A へ戻すと、B を送らず A が残る", async () => {
    const server = fakeServer("A");
    const saver = new TitleSaver();
    saver.markSent("abc", "A");

    saver.schedule("abc", "B");
    saver.schedule("abc", "A");
    await saver.flush();

    expect(server.patched).not.toContain("B");
    expect(server.title).toBe("A");
  });

  it("B を送っている最中に A へ戻すと、B の完了後に A を送って A が残る", async () => {
    const server = fakeServer("A");
    const saver = new TitleSaver();
    saver.markSent("abc", "A");

    server.holdNextPatch();
    saver.schedule("abc", "B");
    const sendingB = saver.flush();
    await vi.waitFor(() => expect(server.patched).toEqual(["B"]));

    saver.schedule("abc", "A");
    const sendingA = saver.flush();
    server.release();
    await Promise.all([sendingB, sendingA]);

    expect(server.patched.at(-1)).toBe("A");
    expect(server.title).toBe("A");
  });

  it("B を送っている最中に A へ戻してから B へ戻すと、B だけが残る", async () => {
    const server = fakeServer("A");
    const saver = new TitleSaver();
    saver.markSent("abc", "A");

    server.holdNextPatch();
    saver.schedule("abc", "B");
    const sendingB = saver.flush();
    await vi.waitFor(() => expect(server.patched).toEqual(["B"]));

    saver.schedule("abc", "A");
    saver.schedule("abc", "B");
    const flushing = saver.flush();
    server.release();
    await Promise.all([sendingB, flushing]);

    expect(server.patched).toEqual(["B"]);
    expect(server.title).toBe("B");
  });
});
