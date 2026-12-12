/**
 * Gist の履歴を読むクライアント (#701 / ADR 0109 決定 3)。
 *
 * 見るのは、宛先 (ページ送り・版の SHA)・資格 (OAuth App の client credentials)・
 * 応答の読み方 (欠けた要素を飛ばし、読めない一覧を「空」と取り違えない)・失敗の分け方。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { appAuth, authorizationValue, GistError } from "../src/lib/github/gist";
import {
  fetchGistAtRevision,
  GIST_COMMITS_PER_PAGE,
  listGistCommits,
  parseGistCommits,
} from "../src/lib/github/gist-history";

const API = "https://api.github.com";
const AUTH = appAuth("client", "secret");

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response): ReturnType<typeof vi.fn> {
  const impl = vi.fn(() => Promise.resolve(response));
  vi.stubGlobal("fetch", impl);
  return impl;
}

function commit(version: string, committedAt = "2026-12-01T00:00:00Z") {
  return { version, committed_at: committedAt, change_status: {}, url: "" };
}

describe("parseGistCommits", () => {
  it("版の SHA とコミット時刻を読む", () => {
    expect(parseGistCommits([commit("cafe", "2026-12-01T00:00:01Z")])).toEqual([
      { revision: "cafe", committedAt: Date.UTC(2026, 11, 1, 0, 0, 1) },
    ]);
  });

  it("形の違う要素は飛ばす (1 つの欠けで一覧ごと捨てない)", () => {
    expect(
      parseGistCommits([
        null,
        { version: 1, committed_at: "2026-12-01T00:00:00Z" },
        { version: "nodate" },
        { version: "baddate", committed_at: "昨日" },
        commit("ok"),
      ]).map((entry) => entry.revision)
    ).toEqual(["ok"]);
  });

  it("配列でなければ失敗にする (履歴が空と取り違えない)", () => {
    expect(() => parseGistCommits({ message: "x" })).toThrow(GistError);
  });
});

describe("listGistCommits", () => {
  it("ページ番号と件数を付けて、OAuth App の資格で読む", async () => {
    const fetchMock = stubFetch(Response.json([commit("a"), commit("b")]));

    const page = await listGistCommits(API, AUTH, "g1", 3);
    expect(page).toEqual({
      commits: [
        { revision: "a", committedAt: Date.UTC(2026, 11, 1) },
        { revision: "b", committedAt: Date.UTC(2026, 11, 1) },
      ],
      hasNext: false,
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ];
    expect(url.href).toBe(
      `${API}/gists/g1/commits?per_page=${GIST_COMMITS_PER_PAGE}&page=3`
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      authorizationValue(AUTH)
    );
  });

  it("満杯のページの後ろにはまだあると読む", async () => {
    stubFetch(
      Response.json(
        Array.from({ length: GIST_COMMITS_PER_PAGE }, (_, index) =>
          commit(`r${index}`)
        )
      )
    );
    expect((await listGistCommits(API, AUTH, "g1", 1)).hasNext).toBe(true);
  });

  it("Gist が無ければ not_found で失敗する", async () => {
    stubFetch(Response.json({ message: "Not Found" }, { status: 404 }));
    await expect(listGistCommits(API, AUTH, "g1", 1)).rejects.toMatchObject({
      kind: "not_found",
    });
  });

  it("レート制限は待つ秒数つきで失敗する", async () => {
    stubFetch(
      Response.json(
        { message: "API rate limit exceeded" },
        { status: 403, headers: { "retry-after": "30" } }
      )
    );
    await expect(listGistCommits(API, AUTH, "g1", 1)).rejects.toMatchObject({
      kind: "rate_limit",
      retryAfterSeconds: 30,
    });
  });
});

describe("fetchGistAtRevision", () => {
  it("版の SHA を付けて読み、LICENSE は作者のファイルに入れない", async () => {
    const fetchMock = stubFetch(
      Response.json({
        id: "g1",
        html_url: "https://gist.github.com/u/g1",
        history: [{ version: "cafe" }],
        files: {
          "sketch.js": { content: "// old" },
          LICENSE: { content: "MIT" },
        },
      })
    );

    const content = await fetchGistAtRevision(API, AUTH, "g1", "cafe");
    expect(content.files).toEqual({ "sketch.js": "// old" });

    const [url] = fetchMock.mock.calls[0] as unknown as [URL];
    expect(url.href).toBe(`${API}/gists/g1/cafe`);
  });
});
