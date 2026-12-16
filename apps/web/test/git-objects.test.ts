/**
 * 版のコミットと pack を組む部品 (#980 / ADR 0152)。
 *
 * 版の ID はここで組んだコミットの SHA になるので (#908 の決定 2)、**Git 自身が組んだ
 * ものと同じ SHA になる**ことを、実際の `git` (`hash-object`・`mktree`・`commit-tree`) と
 * 突き合わせて確かめる。pack は `git index-pack --strict` に読ませる。
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  buildGitCommit,
  gitObject,
  githubNoreplyIdentity,
  isGitTreeFileName,
  type GitCommitInput,
} from "../src/lib/github/git-objects";
import { buildGitPack } from "../src/lib/github/git-pack";

const AUTHOR = githubNoreplyIdentity(12345, "alice");
/** 2026-12-16T00:00:00.789Z。ミリ秒は切り捨てられる。 */
const TIME = Date.UTC(2026, 11, 16) + 789;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** 手元の設定に左右されない git。 */
function git(cwd: string, args: string[], input?: Uint8Array | string): Buffer {
  return execFileSync("git", args, {
    cwd,
    input,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      HOME: cwd,
      TZ: "Asia/Tokyo",
    },
  });
}

function bareRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "p5stage-git-"));
  dirs.push(dir);
  git(dir, ["init", "--quiet", "--bare", "-b", "main"]);
  return dir;
}

function input(overrides: Partial<GitCommitInput> = {}): GitCommitInput {
  return {
    files: {
      "sketch.js": "function setup() {}\n",
      "index.html": "<p>hi</p>\n",
    },
    parent: null,
    author: AUTHOR,
    time: TIME,
    message: "",
    ...overrides,
  };
}

/** git にツリーとコミットを組ませ、SHA を返す。 */
function gitCommitSha(
  repo: string,
  files: Record<string, string>,
  parent: string | null,
  message: string
): string {
  const entries = Object.entries(files).map(([name, content]) => {
    const blob = git(repo, ["hash-object", "-w", "--stdin"], content)
      .toString()
      .trim();
    return `100644 blob ${blob}\t${name}`;
  });
  const tree = git(repo, ["mktree"], `${entries.join("\n")}\n`)
    .toString()
    .trim();
  const seconds = Math.floor(TIME / 1000);
  return execFileSync(
    "git",
    [
      "commit-tree",
      tree,
      ...(parent === null ? [] : ["-p", parent]),
      "-m",
      message,
    ],
    {
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        HOME: repo,
        GIT_AUTHOR_NAME: AUTHOR.name,
        GIT_AUTHOR_EMAIL: AUTHOR.email,
        GIT_AUTHOR_DATE: `@${seconds} +0000`,
        GIT_COMMITTER_NAME: AUTHOR.name,
        GIT_COMMITTER_EMAIL: AUTHOR.email,
        GIT_COMMITTER_DATE: `@${seconds} +0000`,
      },
    }
  )
    .toString()
    .trim();
}

describe("gitObject", () => {
  it("空の blob・空のツリーは Git の既知の SHA になる", async () => {
    expect((await gitObject("blob", new Uint8Array())).sha).toBe(
      "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
    );
    expect((await gitObject("tree", new Uint8Array())).sha).toBe(
      "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    );
  });
});

describe("buildGitCommit", () => {
  it("git の mktree・commit-tree と同じ SHA になる (親あり・日本語・UTF-8 のバイト順)", async () => {
    const repo = bareRepo();
    // U+FF5E (UTF-8 で EF..) と U+1F600 (F0..) は、UTF-16 の比較だと順が逆になる。
    const files = {
      "sketch.js": "// 円を描く\ncircle(1, 2, 3);\n",
      "～memo.txt": "全角のチルダ\n",
      "😀.txt": "絵文字\n",
      "README.md": "",
      "Z.js": "z\n",
      "a.js": "a\n",
    };
    const first = await buildGitCommit(input({ files, message: "first" }));
    expect(first.sha).toBe(gitCommitSha(repo, files, null, "first"));

    const second = await buildGitCommit(
      input({ files, parent: first.sha, message: "second" })
    );
    expect(second.sha).toBe(gitCommitSha(repo, files, first.sha, "second"));
  });

  it("同じ入力からは同じ SHA になり、時刻・親・中身・作者のどれかが違えば変わる", async () => {
    const base = await buildGitCommit(input());
    expect((await buildGitCommit(input())).sha).toBe(base.sha);
    // ミリ秒だけの違いは同じ秒なので同じ SHA。
    expect((await buildGitCommit(input({ time: TIME + 100 }))).sha).toBe(
      base.sha
    );

    const variants = [
      input({ time: TIME + 1000 }),
      input({ parent: base.sha }),
      input({ files: { "sketch.js": "function setup() {}\n" } }),
      input({ author: githubNoreplyIdentity(1, "bob") }),
      input({ message: "m" }),
    ];
    for (const variant of variants) {
      expect((await buildGitCommit(variant)).sha).not.toBe(base.sha);
    }
  });

  it("時差は常に +0000 で、作者は noreply のアドレスになる", async () => {
    const commit = await buildGitCommit(input());
    const body = new TextDecoder().decode(commit.objects[0]!.body);
    const seconds = Math.floor(TIME / 1000);
    expect(body).toContain(
      `author alice <12345+alice@users.noreply.github.com> ${seconds} +0000\n`
    );
    expect(body).toContain(
      `committer alice <12345+alice@users.noreply.github.com> ${seconds} +0000\n`
    );
  });

  it("名前とメールの < > 改行は落とす", async () => {
    const commit = await buildGitCommit(
      input({ author: { name: "a<b>\nc", email: "x>@y<\n" } })
    );
    const body = new TextDecoder().decode(commit.objects[0]!.body);
    expect(body).toContain("author abc <x@y> ");
  });

  it("ツリーに置けない名前とファイルの無い版を断る", async () => {
    for (const name of ["", ".", "..", ".git", ".GIT", "a/b", "a\0b"]) {
      expect(isGitTreeFileName(name)).toBe(false);
      await expect(
        buildGitCommit(input({ files: { [name]: "x" } }))
      ).rejects.toThrow();
    }
    expect(isGitTreeFileName(".gitignore")).toBe(true);
    await expect(buildGitCommit(input({ files: {} }))).rejects.toThrow();
    await expect(buildGitCommit(input({ parent: "abc" }))).rejects.toThrow();
    await expect(buildGitCommit(input({ time: -1000 }))).rejects.toThrow();
  });
});

describe("buildGitCommit の残すファイル", () => {
  it("中身を渡した場合と同じツリーになり、blob は送る分に入らない", async () => {
    const data = "a,b\n1,2\n";
    const { sha } = await gitObject("blob", new TextEncoder().encode(data));
    const files = { "index.html": "<!doctype html>\n" };
    const whole = await buildGitCommit(
      input({ files: { ...files, "data.csv": data } })
    );
    const kept = await buildGitCommit(
      input({ files, kept: { "data.csv": sha } })
    );
    expect(kept.sha).toBe(whole.sha);
    expect(kept.objects.map((o) => o.sha)).not.toContain(sha);
    expect(whole.objects.map((o) => o.sha)).toContain(sha);
  });

  it("書くファイルと重なる名前・不正な SHA・置けない名前は断る", async () => {
    const files = { "a.js": "x" };
    const sha = "a".repeat(40);
    const broken: Record<string, string>[] = [
      { "a.js": sha },
      { "b.js": "abc" },
      { ".git": sha },
    ];
    for (const kept of broken) {
      await expect(buildGitCommit(input({ files, kept }))).rejects.toThrow();
    }
  });
});

describe("buildGitPack", () => {
  it("git index-pack --strict が読め、同じ blob は 1 つにまとまり、各版を復元できる", async () => {
    const repo = bareRepo();
    const html = "<!doctype html>\n<script src=sketch.js></script>\n";
    const commits = [];
    let parent: string | null = null;
    for (let i = 0; i < 5; i++) {
      const commit = await buildGitCommit(
        input({
          files: {
            "index.html": html,
            "sketch.js": `const n = ${i}; // ${"あ".repeat(i)}\n`,
          },
          parent,
          time: TIME + i * 5000,
        })
      );
      commits.push(commit);
      parent = commit.sha;
    }
    const pack = await buildGitPack(
      commits.flatMap((commit) => commit.objects)
    );
    // 5 コミット + 5 ツリー + sketch.js 5 版 + index.html 1 つ。
    expect(new DataView(pack.buffer, pack.byteOffset).getUint32(8)).toBe(16);

    git(repo, ["index-pack", "--strict", "--stdin"], pack);
    git(repo, ["update-ref", "refs/heads/main", commits[4]!.sha]);
    git(repo, ["fsck", "--strict", "--no-dangling"]);
    expect(
      git(repo, ["rev-list", "main"]).toString().trim().split("\n")
    ).toEqual(commits.map((commit) => commit.sha).reverse());
    expect(git(repo, ["show", `${commits[2]!.sha}:sketch.js`]).toString()).toBe(
      "const n = 2; // ああ\n"
    );
  });

  it("壊れた pack は git index-pack が断る (照合が効いていることの対照)", async () => {
    const repo = bareRepo();
    const commit = await buildGitCommit(input());
    const pack = await buildGitPack(commit.objects);
    pack[pack.length - 1]! ^= 0xff;
    expect(() =>
      git(repo, ["index-pack", "--strict", "--stdin"], pack)
    ).toThrow();
  });
});
