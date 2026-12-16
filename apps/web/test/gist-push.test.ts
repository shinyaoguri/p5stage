/**
 * 版のコミットをまとめて Gist へ push する (#980 / ADR 0152)。
 *
 * 相手は偽の fetch の裏に置いた**実際の `git receive-pack --stateless-rpc`** (GitHub の
 * Smart HTTP と同じ受け手の処理)。送った後のリポジトリを `git fsck --strict` と各版の
 * 中身で照合する。先端の照合 (競合・再送・途中まで届いた後の続き) もここで確かめる。
 * 実 GitHub での確認は #908 のコメントに残してある。
 */

import { describe, expect, it } from "vitest";

import { GistError } from "../src/lib/github/gist";
import {
  pushGistCommits,
  type GistPushInput,
} from "../src/lib/github/gist-push";
import {
  buildGitCommit,
  concatBytes,
  githubNoreplyIdentity,
  type GitCommit,
} from "../src/lib/github/git-objects";
import {
  FLUSH_PKT,
  parseReceivePackAdvertisement,
  parseReportStatus,
  pktLine,
  readPktLines,
} from "../src/lib/github/git-protocol";

import { FakeGist, git, GIST_ID } from "./helpers/fake-gist";

const ORIGIN = "http://127.0.0.1:9";
const TOKEN = "gho_secret_token_value";
const AUTHOR = githubNoreplyIdentity(12345, "alice");
const START = Date.UTC(2026, 11, 16, 1, 0, 0);

/** `base` から `count` 版のコミットを 5 秒おきに作る。第 3 版で足したファイルを第 9 版で消す。 */
async function chain(
  base: string,
  count: number,
  from = 1
): Promise<GitCommit[]> {
  const commits: GitCommit[] = [];
  let parent = base;
  for (let i = from; i < from + count; i++) {
    const files: Record<string, string> = {
      "index.html": "<!doctype html>\n",
      "sketch.js": `const sample = ${i}; // 第 ${i} 版\n`,
    };
    if (i >= 3 && i < 9) files["extra.js"] = "// 第 3 版で足した\n";
    const commit = await buildGitCommit({
      files,
      parent,
      author: AUTHOR,
      time: START + i * 5000,
      message: "",
    });
    commits.push(commit);
    parent = commit.sha;
  }
  return commits;
}

function push(gist: FakeGist, base: string, commits: readonly GitCommit[]) {
  const input: GistPushInput = {
    gitOrigin: ORIGIN,
    gistId: GIST_ID,
    token: TOKEN,
    base,
    commits,
    fetcher: gist.fetcher,
  };
  return pushGistCommits(input);
}

describe("pushGistCommits", () => {
  it("12 版を 1 回の POST で送り、全版の SHA・順序・中身・ファイルの増減が残る", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    const commits = await chain(base, 12);

    const result = await push(gist, base, commits);

    expect(result).toEqual({
      kind: "pushed",
      ref: "refs/heads/main",
      from: base,
      to: commits[11]!.sha,
      commits: 12,
    });
    expect(gist.requests.map((request) => request.method)).toEqual([
      "GET",
      "POST",
    ]);
    git(gist.bare, ["fsck", "--strict", "--no-dangling"]);
    expect(gist.history()).toEqual([
      ...commits.map((c) => c.sha).reverse(),
      base,
    ]);
    expect(gist.show(commits[5]!.sha, "sketch.js")).toBe(
      "const sample = 6; // 第 6 版\n"
    );
    expect(gist.names(commits[1]!.sha)).toEqual(["index.html", "sketch.js"]);
    expect(gist.names(commits[2]!.sha)).toEqual([
      "extra.js",
      "index.html",
      "sketch.js",
    ]);
    expect(gist.names(commits[8]!.sha)).toEqual(["index.html", "sketch.js"]);
    // 時刻は版の時刻のまま (秒)。
    const times = git(gist.bare, ["log", "--format=%at", "main", "-12"])
      .toString()
      .trim()
      .split("\n");
    expect(times.map(Number).reverse()).toEqual(
      commits.map((_, i) => Math.floor((START + (i + 1) * 5000) / 1000))
    );
  });

  it("トークンは Basic 認証で送り、宛先は <Gist ID>.git の下", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    await push(gist, base, await chain(base, 1));
    for (const request of gist.requests) {
      expect(request.url.startsWith(`${ORIGIN}/${GIST_ID}.git/`)).toBe(true);
      expect(request.authorization).toBe(
        `Basic ${btoa(`x-access-token:${TOKEN}`)}`
      );
    }
  });

  it("同じ版をもう一度送っても、先端が一致すれば POST しない (応答を失った後の再送)", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    const commits = await chain(base, 4);
    await push(gist, base, commits);

    const again = await push(gist, base, commits);

    expect(again).toEqual({
      kind: "up_to_date",
      ref: "refs/heads/main",
      to: commits[3]!.sha,
    });
    expect(gist.posts()).toBe(1);
    expect(gist.history()).toHaveLength(5);
  });

  it("途中の版まで届いていれば、続きだけを送る", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    const commits = await chain(base, 12);
    await push(gist, base, commits.slice(0, 5));

    const result = await push(gist, base, commits);

    expect(result).toEqual({
      kind: "pushed",
      ref: "refs/heads/main",
      from: commits[4]!.sha,
      to: commits[11]!.sha,
      commits: 7,
    });
    git(gist.bare, ["fsck", "--strict", "--no-dangling"]);
    expect(gist.history()).toEqual([
      ...commits.map((c) => c.sha).reverse(),
      base,
    ]);
  });

  it("Gist が直接編集されて先端が違えば、送らずに競合を返す", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    const commits = await chain(base, 3);
    const edited = gist.edit({ "sketch.js": "// GitHub の画面で直した\n" });

    const result = await push(gist, base, commits);

    expect(result).toEqual({
      kind: "conflict",
      reason: "diverged",
      remoteTip: edited,
    });
    expect(gist.posts()).toBe(0);
    expect(gist.tip()).toBe(edited);
  });

  it("先端を確かめてから送るまでの間に先へ進められたら、受け手が断り、上書きしない", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    const commits = await chain(base, 3);
    let edited = "";
    gist.beforePost = () => {
      gist.beforePost = null;
      edited = gist.edit({ "sketch.js": "// 別のタブから\n" });
    };

    const result = await push(gist, base, commits);

    expect(result).toEqual({
      kind: "conflict",
      reason: "diverged",
      remoteTip: edited,
    });
    expect(gist.tip()).toBe(edited);
    expect(gist.requests.map((request) => request.method)).toEqual([
      "GET",
      "POST",
      "GET",
    ]);
  });

  it("ブランチが 1 本でなければ、どこへも送らない", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    git(gist.bare, ["branch", "other", "main"]);

    const result = await push(gist, base, await chain(base, 1));

    expect(result).toEqual({
      kind: "conflict",
      reason: "branch",
      remoteTip: null,
    });
    expect(gist.posts()).toBe(0);
  });

  it("古い Gist の master にも送る", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    git(gist.bare, ["branch", "-m", "main", "master"]);

    const commits = await chain(base, 2);
    const result = await push(gist, base, commits);

    expect(result).toMatchObject({ kind: "pushed", ref: "refs/heads/master" });
    expect(gist.tip("master")).toBe(commits[1]!.sha);
  });

  it("親がつながっていないコミットの列は、送る前に断る", async () => {
    const gist = new FakeGist();
    const base = gist.tip();
    const commits = await chain(base, 3);
    await expect(
      push(gist, base, [commits[0]!, commits[2]!])
    ).rejects.toThrow();
    await expect(push(gist, base, [])).rejects.toThrow();
    await expect(push(gist, commits[0]!.sha, commits)).rejects.toThrow();
    expect(gist.requests).toHaveLength(0);
  });
});

describe("pushGistCommits の失敗の種類", () => {
  async function failure(
    response: (method: string) => Response | null,
    fetcher?: typeof fetch
  ): Promise<GistError> {
    const gist = new FakeGist();
    gist.override = response;
    const base = gist.tip();
    const error = await pushGistCommits({
      gitOrigin: ORIGIN,
      gistId: GIST_ID,
      token: TOKEN,
      base,
      commits: await chain(base, 1),
      fetcher: fetcher ?? gist.fetcher,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GistError);
    // トークンを例外の文言に写さない。
    expect((error as GistError).message).not.toContain(TOKEN);
    return error as GistError;
  }

  it("401 は認証切れ、404 は Gist が無い", async () => {
    expect((await failure(() => new Response("", { status: 401 }))).kind).toBe(
      "auth"
    );
    expect((await failure(() => new Response("", { status: 404 }))).kind).toBe(
      "not_found"
    );
  });

  it("429 と、二次レート制限の 403 は制限で、待つ秒数を返す", async () => {
    const limited = await failure(
      () => new Response("", { status: 429, headers: { "Retry-After": "120" } })
    );
    expect(limited.kind).toBe("rate_limit");
    expect(limited.retryAfterSeconds).toBe(120);

    const secondary = await failure(
      () =>
        new Response("You have exceeded a secondary rate limit", {
          status: 403,
        })
    );
    expect(secondary.kind).toBe("rate_limit");
    expect(secondary.retryAfterSeconds).toBe(60);
  });

  it("権限の無い 403 と 5xx はその他", async () => {
    expect(
      (await failure(() => new Response("Permission denied", { status: 403 })))
        .kind
    ).toBe("api");
    expect((await failure(() => new Response("", { status: 502 }))).kind).toBe(
      "api"
    );
  });

  it("POST の段階の失敗も同じ種類に分ける", async () => {
    const error = await failure((method) =>
      method === "POST"
        ? new Response("", { status: 429, headers: { "Retry-After": "30" } })
        : null
    );
    expect(error.kind).toBe("rate_limit");
    expect(error.retryAfterSeconds).toBe(30);
  });

  it("Git の応答でないもの (ログイン画面の HTML など) はその他", async () => {
    const error = await failure(
      () =>
        new Response("<html></html>", {
          headers: { "Content-Type": "text/html" },
        })
    );
    expect(error.kind).toBe("api");
  });

  it("届かなければ通信の失敗", async () => {
    const error = await failure(() => null, (async () => {
      throw new TypeError(`fetch failed for ${TOKEN}`);
    }) as typeof fetch);
    expect(error.kind).toBe("network");
  });

  it("ref の更新を断られても先端が動いていなければ、受け付けられなかった扱い", async () => {
    const report = concatBytes([
      pktLine("unpack ok\n"),
      pktLine("ng refs/heads/main pre-receive hook declined\n"),
      new TextEncoder().encode(FLUSH_PKT),
    ]);
    const error = await failure((method) =>
      method === "POST"
        ? new Response(report, {
            headers: {
              "Content-Type": "application/x-git-receive-pack-result",
            },
          })
        : null
    );
    expect(error.kind).toBe("rejected");
  });
});

describe("git-protocol", () => {
  const encoder = new TextEncoder();

  it("pkt-line は長さを 4 桁の 16 進で前に付け、区切りは null で読む", () => {
    const bytes = concatBytes([
      pktLine("a\n"),
      encoder.encode(FLUSH_PKT),
      pktLine("あ"),
    ]);
    expect(new TextDecoder().decode(bytes.subarray(0, 6))).toBe("0006a\n");
    expect(readPktLines(bytes)).toEqual(["a\n", null, "あ"]);
    expect(() => readPktLines(encoder.encode("0009ab"))).toThrow();
    expect(() => readPktLines(encoder.encode("0002"))).toThrow();
  });

  it("ref の広告から先端と capabilities を読み、ERR は失敗にする", () => {
    const sha = "a".repeat(40);
    const bytes = concatBytes([
      pktLine("# service=git-receive-pack\n"),
      encoder.encode(FLUSH_PKT),
      pktLine(`${sha} refs/heads/main\0report-status delete-refs agent=x\n`),
      pktLine(`${"b".repeat(40)} refs/tags/v1\n`),
      encoder.encode(FLUSH_PKT),
    ]);
    const parsed = parseReceivePackAdvertisement(bytes);
    expect([...parsed.refs]).toEqual([
      ["refs/heads/main", sha],
      ["refs/tags/v1", "b".repeat(40)],
    ]);
    expect(parsed.capabilities.has("report-status")).toBe(true);

    expect(() =>
      parseReceivePackAdvertisement(
        concatBytes([pktLine("ERR access denied\n"), encoder.encode(FLUSH_PKT)])
      )
    ).toThrow("access denied");
  });

  it("report-status の ok と ng を読む", () => {
    const bytes = concatBytes([
      pktLine("unpack ok\n"),
      pktLine("ok refs/heads/main\n"),
      pktLine(
        "ng refs/heads/x cannot lock ref 'refs/heads/x': is at a but expected b\n"
      ),
      encoder.encode(FLUSH_PKT),
    ]);
    const status = parseReportStatus(bytes);
    expect(status.unpackError).toBeNull();
    expect(status.refs.get("refs/heads/main")).toBeNull();
    expect(status.refs.get("refs/heads/x")).toContain("but expected");
  });
});
