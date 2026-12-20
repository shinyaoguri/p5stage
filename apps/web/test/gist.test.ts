/**
 * Gist API クライアント (Phase 2-3)。
 *
 * 見るのは 2 つ。**応答をどう読むか** (リビジョンが取れているか、取れなかった中身を
 * 空文字と取り違えていないか) と、**失敗をどう分けるか** (利用者の次の一手が
 * 「ログインし直す」「待つ」「直す」で変わるため)。
 */

import { TITLE_FILE_MARKER } from "@p5stage/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  appAuth,
  authorizationValue,
  createGist,
  fetchGist,
  fetchGistForDelivery,
  GistError,
  parseGistContent,
  parseGistRevision,
  rawUrlBlobSha,
  updateGist,
  userAuth,
} from "../src/lib/github/gist";

/** 本物の宛先。差し替えの仕組みは origins.test.ts が見る。 */
const API = "https://api.github.com";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** GitHub の応答を 1 回分だけ差し替える。 */
function stubFetch(response: Response | Error): ReturnType<typeof vi.fn> {
  const impl = vi.fn(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response)
  );
  vi.stubGlobal("fetch", impl);
  return impl;
}

function gistJson(overrides: Record<string, unknown> = {}): Response {
  return Response.json({
    id: "abc123",
    html_url: "https://gist.github.com/u/abc123",
    description: "波紋 — p5stage",
    history: [{ version: "cafe1234" }],
    files: { "sketch.js": { filename: "sketch.js", content: "// hi" } },
    ...overrides,
  });
}

describe("parseGistRevision", () => {
  it("history の先頭をリビジョンとして読む", () => {
    expect(
      parseGistRevision({
        id: "abc123",
        html_url: "https://gist.github.com/u/abc123",
        history: [
          { version: "cafe1234", committed_at: "2026-01-02T03:04:05Z" },
          { version: "older", committed_at: "2026-01-01T00:00:00Z" },
        ],
      })
    ).toEqual({
      id: "abc123",
      url: "https://gist.github.com/u/abc123",
      revision: "cafe1234",
      // 配信の版の世代 (#778)。
      committedAt: Date.parse("2026-01-02T03:04:05Z"),
    });
  });

  it("版ができた時刻が読めなければ null にする (版そのものは読む)", () => {
    expect(
      parseGistRevision({
        id: "abc123",
        html_url: "https://gist.github.com/u/abc123",
        history: [{ version: "cafe1234", committed_at: "not a date" }],
      }).committedAt
    ).toBeNull();
  });

  it("リビジョンが読めなければ失敗にする", () => {
    // 後から辿れない保存は履歴として意味を持たないので、成功にしない。
    expect(() =>
      parseGistRevision({ id: "abc", html_url: "https://x", history: [] })
    ).toThrow(GistError);
    expect(() => parseGistRevision(null)).toThrow(GistError);
  });
});

describe("parseGistContent", () => {
  it("中身を取れなかったファイルは名前だけ返す", () => {
    // 空文字として扱うと、次の保存でその中身を消してしまう。
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: {
        "big.csv": { truncated: true, content: "先頭だけ" },
        "sketch.js": { content: "// hi" },
        "gone.js": null,
      },
    });

    expect(content.files).toEqual({ "sketch.js": "// hi" });
    expect(content.truncated).toEqual(["big.csv"]);
    expect(content.truncatedBlobs).toEqual({});
  });

  it("中身を取れなかったファイルの blob の SHA を raw_url から読む (#1020)", () => {
    // Gist へ後から push する経路は、この SHA でファイルを送らずにツリーへ残す。
    const sha = "bf6d260e225c56bce3f7aae7cb9b3ef03036b5f0";
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: {
        "big.csv": {
          truncated: true,
          raw_url: `https://gist.githubusercontent.com/alice/abc/raw/${sha}/big.csv`,
        },
        "sketch.js": {
          content: "// hi",
          raw_url: `https://gist.githubusercontent.com/alice/abc/raw/${"1".repeat(40)}/sketch.js`,
        },
      },
    });

    expect(content.truncatedBlobs).toEqual({ "big.csv": sha });
  });

  it("raw_url の形が違えば SHA を読まない", () => {
    expect(
      rawUrlBlobSha(
        "https://gist.githubusercontent.com/alice/abc/raw/bf6d260e225c56bce3f7aae7cb9b3ef03036b5f0/a.txt"
      )
    ).toBe("bf6d260e225c56bce3f7aae7cb9b3ef03036b5f0");
    // 区画が SHA の形でない・raw が無い・URL でない・文字列でない。
    expect(
      rawUrlBlobSha("https://gist.githubusercontent.com/alice/abc/raw/a.txt")
    ).toBeNull();
    expect(
      rawUrlBlobSha(
        "https://gist.githubusercontent.com/alice/abc/bf6d260e225c56bce3f7aae7cb9b3ef03036b5f0/a.txt"
      )
    ).toBeNull();
    expect(
      rawUrlBlobSha(
        "https://gist.githubusercontent.com/alice/abc/raw/BF6D260E225C56BCE3F7AAE7CB9B3EF03036B5F0/a.txt"
      )
    ).toBeNull();
    expect(rawUrlBlobSha("raw/bf6d260e")).toBeNull();
    expect(rawUrlBlobSha(undefined)).toBeNull();
  });

  it("LICENSE はファイルから外し、中身を別に持つ (#289)", () => {
    // p5stage が書くコピーなので、エディタにも配信用のコピーにも出さない。大きすぎて
    // truncated になっていても「読めなかったファイル」には数えない。
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: {
        LICENSE: { content: "SPDX-License-Identifier: MIT" },
        "sketch.js": { content: "// hi" },
      },
    });

    expect(content.files).toEqual({ "sketch.js": "// hi" });
    expect(content.license).toBe("SPDX-License-Identifier: MIT");
    expect(content.truncated).toEqual([]);

    const big = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: { LICENSE: { truncated: true }, "sketch.js": { content: "x" } },
    });
    expect(big.truncated).toEqual([]);
    expect(big.license).not.toBeNull();
  });

  it("名前がちょうど LICENSE でなければ作者のファイルとして残す", () => {
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: {
        license: { content: "mine" },
        "LICENSE.txt": { content: "mine too" },
      },
    });

    expect(content.files).toEqual({
      license: "mine",
      "LICENSE.txt": "mine too",
    });
    expect(content.license).toBeNull();
  });

  it("目印のあるタイトルファイルは作品のファイルから外し、名前だけ返す (#303)", () => {
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: {
        "!波紋.md": { content: `${TITLE_FILE_MARKER}\n# 波紋\n` },
        "sketch.js": { content: "// hi" },
      },
    });

    expect(content.files).toEqual({ "sketch.js": "// hi" });
    expect(content.truncated).toEqual([]);
    expect(content.titleFiles).toEqual(["!波紋.md"]);
  });

  it("目印の無い ! 始まりのファイルは作者のファイルとして残す", () => {
    // 名前で外すと、取り込んだ Gist の作者のメモが保存で消える。
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: {
        "!notes.md": { content: "# メモ\n" },
        "!big.md": { truncated: true },
      },
    });

    expect(content.files).toEqual({ "!notes.md": "# メモ\n" });
    expect(content.truncated).toEqual(["!big.md"]);
    expect(content.titleFiles).toEqual([]);
  });

  it("持ち主と公開範囲を読む (取り込みの判断材料)", () => {
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: { "sketch.js": { content: "// hi" } },
      owner: { id: 4242, login: "someone" },
      public: true,
    });

    expect(content.ownerId).toBe(4242);
    expect(content.isPublic).toBe(true);
  });

  it("持ち主が読めなければ null (自分のものに倒さない)", () => {
    // 匿名 Gist には owner が無い。ここを 0 や「自分」に倒すと、取り込みの
    // 所有者確認がすり抜ける。
    const content = parseGistContent({
      id: "abc",
      html_url: "https://x",
      history: [{ version: "v1" }],
      files: { "sketch.js": { content: "// hi" } },
    });

    expect(content.ownerId).toBeNull();
    // 公開の側へも倒さない (誤りが意図しない公開にならない向き)。
    expect(content.isPublic).toBe(false);
  });
});

describe("createGist", () => {
  it("公開範囲を指定して POST する", async () => {
    const fetchMock = stubFetch(
      gistJson({ id: "a".repeat(32), owner: { id: 42 }, public: false })
    );

    const revision = await createGist({
      ownerId: 42,
      apiOrigin: API,
      token: "t",
      files: { "sketch.js": { content: "// hi" } },
      description: "波紋 — p5stage",
      isPublic: false,
    });

    expect(revision.revision).toBe("cafe1234");
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe("https://api.github.com/gists");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({ public: false });
  });
});

describe("updateGist", () => {
  it("その Gist を PATCH する", async () => {
    const fetchMock = stubFetch(gistJson({ owner: { id: 42 } }));

    await updateGist({
      ownerId: 42,
      apiOrigin: API,
      token: "t",
      gistId: "abc123",
      files: { "old.js": null },
      description: "波紋 — p5stage",
    });

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe("https://api.github.com/gists/abc123");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body)).files).toEqual({ "old.js": null });
  });

  it("宛先は引数で決まる (E2E がテストダブルを指せる)", async () => {
    const fetchMock = stubFetch(gistJson({ owner: { id: 42 } }));

    await updateGist({
      ownerId: 42,
      apiOrigin: "http://localhost:8792",
      token: "t",
      gistId: "abc123",
      files: { "sketch.js": { content: "// hi" } },
      description: "波紋 — p5stage",
    });

    // ここが定数に戻ると、E2E が本物の GitHub を叩きにいく (ADR 0013)。
    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(String(url)).toBe("http://localhost:8792/gists/abc123");
  });
});

describe("失敗の分け方", () => {
  it("401 は auth", async () => {
    stubFetch(new Response("", { status: 401 }));

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "auth",
    });
  });

  it("404 は not_found", async () => {
    stubFetch(new Response("", { status: 404 }));

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "not_found",
    });
  });

  it("残数 0 の 403 はレート制限 (認可の失敗と取り違えない)", async () => {
    stubFetch(
      new Response("", {
        status: 403,
        headers: { "x-ratelimit-remaining": "0" },
      })
    );

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "rate_limit",
    });
  });

  it("残数の残る 403 でも、retry-after があればレート制限 (二次制限 — #705)", async () => {
    stubFetch(
      new Response("", {
        status: 403,
        headers: { "x-ratelimit-remaining": "4821", "retry-after": "90" },
      })
    );

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "rate_limit",
      retryAfterSeconds: 90,
    });
  });

  it("ヘッダの手がかりが無い 403 は、本文の文言で二次制限と見分けて 1 分待つ", async () => {
    stubFetch(
      Response.json(
        {
          message:
            "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
        },
        { status: 403, headers: { "x-ratelimit-remaining": "4821" } }
      )
    );

    const error: unknown = await fetchGist(API, "t", "abc").catch(
      (reason: unknown) => reason
    );
    expect(error).toMatchObject({ kind: "rate_limit", retryAfterSeconds: 60 });
    // GitHub の英語の文言をそのまま見せない。
    expect((error as GistError).message).toContain("利用制限");
  });

  it("残数 0 なら、枠が戻る時刻 (x-ratelimit-reset) まで待つ", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 0, 0, 0) });
    try {
      const reset = Date.UTC(2026, 11, 11, 0, 20, 0) / 1000;
      stubFetch(
        new Response("", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          },
        })
      );

      await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
        kind: "rate_limit",
        retryAfterSeconds: 20 * 60,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("枠が戻る時刻がもう過ぎていたら、0 秒や負の秒数にせず 1 分待つ", async () => {
    stubFetch(
      new Response("", {
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1" },
      })
    );

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "rate_limit",
      retryAfterSeconds: 60,
    });
  });

  it("権限が無いだけの 403 はレート制限にしない", async () => {
    stubFetch(
      Response.json(
        { message: "Resource not accessible by integration" },
        { status: 403, headers: { "x-ratelimit-remaining": "4821" } }
      )
    );

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "api",
      message: "Resource not accessible by integration",
      retryAfterSeconds: null,
    });
  });

  it("422 は rejected (送った内容の問題)", async () => {
    stubFetch(Response.json({ message: "Validation Failed" }, { status: 422 }));

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "rejected",
      message: "Validation Failed",
    });
  });

  it("届かなければ network", async () => {
    stubFetch(new TypeError("failed to fetch"));

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "network",
    });
  });

  it("JSON でない 200 は api", async () => {
    stubFetch(new Response("<html>", { status: 200 }));

    await expect(fetchGist(API, "t", "abc")).rejects.toMatchObject({
      kind: "api",
    });
  });
});

describe("authorizationValue", () => {
  it("利用者のトークンは Bearer", () => {
    expect(authorizationValue(userAuth("gho_secret"))).toBe(
      "Bearer gho_secret"
    );
  });

  it("app の client credentials は Basic (匿名にしない)", () => {
    // 匿名は 60 回/時/IP で、Workers の出口 IP は多数の利用者と共有される。
    // 認証付きにすると 5,000 回/時/app になり、304 もレート制限を消費しなくなる。
    expect(authorizationValue(appAuth("Ov23li", "secret"))).toBe(
      `Basic ${btoa("Ov23li:secret")}`
    );
  });
});

describe("fetchGistForDelivery", () => {
  const auth = appAuth("Ov23li", "secret");

  it("ETag があれば条件付き GET にする", async () => {
    const impl = stubFetch(gistJson());

    await fetchGistForDelivery(API, auth, "abc", '"v1"');

    const init = impl.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("If-None-Match")).toBe('"v1"');
  });

  it("ETag が無ければ条件を付けない", async () => {
    const impl = stubFetch(gistJson());

    await fetchGistForDelivery(API, auth, "abc", null);

    const init = impl.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has("If-None-Match")).toBe(false);
  });

  it("304 は unchanged (中身は来ない)", async () => {
    stubFetch(new Response(null, { status: 304 }));

    await expect(
      fetchGistForDelivery(API, auth, "abc", '"v1"')
    ).resolves.toEqual({
      kind: "unchanged",
    });
  });

  it("変わっていれば中身と次の ETag を返す", async () => {
    stubFetch(
      Response.json(
        {
          id: "abc123",
          html_url: "https://gist.github.com/u/abc123",
          history: [{ version: "cafe1234" }],
          files: { "sketch.js": { filename: "sketch.js", content: "// hi" } },
        },
        { headers: { ETag: '"v2"' } }
      )
    );

    const result = await fetchGistForDelivery(API, auth, "abc", '"v1"');

    expect(result).toMatchObject({
      kind: "changed",
      etag: '"v2"',
      content: { revision: "cafe1234", files: { "sketch.js": "// hi" } },
    });
  });

  it("404 は not_found (作者が消した = tombstone の材料)", async () => {
    stubFetch(new Response("", { status: 404 }));

    await expect(
      fetchGistForDelivery(API, auth, "abc", null)
    ).rejects.toMatchObject({ kind: "not_found" });
  });

  it("届かなければ network", async () => {
    stubFetch(new TypeError("failed to fetch"));

    await expect(
      fetchGistForDelivery(API, auth, "abc", null)
    ).rejects.toBeInstanceOf(GistError);
  });
});
