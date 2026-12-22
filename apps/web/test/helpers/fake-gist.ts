/**
 * 偽の Gist (#980 / #982)。偽の fetch の裏に**実際の `git receive-pack --stateless-rpc`**
 * (GitHub の Smart HTTP と同じ受け手の処理) を置く。
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach } from "vitest";

import {
  restFile,
  restFileList,
  wantsBase64,
} from "../../../../e2e/fake-github/rest-file";
import { concatBytes } from "../../src/lib/github/git-objects";
import { FLUSH_PKT, pktLine } from "../../src/lib/github/git-protocol";

export const GIST_ID = "0123456789abcdef0123";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "p5stage-gist-push-"));
  dirs.push(dir);
  return dir;
}

export function git(
  cwd: string,
  args: string[],
  input?: Uint8Array | string
): Buffer {
  return execFileSync("git", args, {
    cwd,
    input,
    stdio: ["pipe", "pipe", "pipe"],
    // 1MB を超えるファイルの版も読む (既定の上限は 1MB)。
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      HOME: cwd,
      GIT_AUTHOR_NAME: "someone",
      GIT_AUTHOR_EMAIL: "someone@example.com",
      GIT_COMMITTER_NAME: "someone",
      GIT_COMMITTER_EMAIL: "someone@example.com",
    },
  });
}

export interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
}

/**
 * 偽の Gist。`bare` が Gist のリポジトリ、`work` は GitHub の画面での直接の編集の代わり。
 * REST で作った Gist と同じく、最初の版は p5stage の外で作られている。
 */
export class FakeGist {
  readonly bare = tempDir();
  readonly work = tempDir();
  readonly requests: Recorded[] = [];
  /** POST を受ける直前に走らせる (GET と POST の間に先端が動く場合)。 */
  beforePost: (() => void) | null = null;
  /** 応答を差し替える (失敗の種類の確認)。 */
  override: ((method: string) => Response | null) | null = null;

  constructor(readonly id: string = GIST_ID) {
    git(this.bare, ["init", "--quiet", "--bare", "-b", "main"]);
    git(this.work, ["init", "--quiet", "-b", "main"]);
    git(this.work, ["remote", "add", "origin", this.bare]);
    this.edit({ "index.html": "<!doctype html>\n", "sketch.js": "// 0\n" });
  }

  /** 作業用の複製でコミットして Gist へ送る (直接の編集)。null は削除。 */
  edit(files: Record<string, string | Uint8Array | null>): string {
    if (this.hasMain()) {
      git(this.work, ["fetch", "--quiet", "origin", "main"]);
      git(this.work, ["reset", "--quiet", "--hard", "FETCH_HEAD"]);
    }
    for (const [name, content] of Object.entries(files)) {
      if (content === null) rmSync(join(this.work, name));
      else writeFileSync(join(this.work, name), content);
    }
    git(this.work, ["add", "-A"]);
    git(this.work, ["commit", "--quiet", "-m", "edit"]);
    git(this.work, ["push", "--quiet", "origin", "HEAD:main"]);
    return this.tip();
  }

  private hasMain(): boolean {
    return git(this.bare, ["for-each-ref", "refs/heads/main"]).length > 0;
  }

  tip(ref = "main"): string {
    return git(this.bare, ["rev-parse", ref]).toString().trim();
  }

  history(): string[] {
    return git(this.bare, ["rev-list", "main"]).toString().trim().split("\n");
  }

  show(sha: string, name: string): string {
    return git(this.bare, ["show", `${sha}:${name}`]).toString();
  }

  names(sha: string): string[] {
    return git(this.bare, ["ls-tree", "--name-only", sha])
      .toString()
      .trim()
      .split("\n");
  }

  /**
   * REST の応答 (`/gists/{id}`・`/gists/{id}/commits`・`/gists/{id}/{sha}`)。1 ファイルの形は
   * 本物の応答に合わせてある (`restFile`)。
   */
  rest(url: URL, ownerId: number, init?: RequestInit): Response {
    const base64 = wantsBase64(new Headers(init?.headers).get("accept"));
    const at =
      url.pathname === `/gists/${this.id}`
        ? this.tip()
        : url.pathname.replace(`/gists/${this.id}/`, "");
    const from = at === "commits" ? "main" : at;
    const history = git(this.bare, ["log", "--format=%H %ct", from])
      .toString()
      .trim()
      .split("\n")
      .map((line) => line.split(" ") as [string, string])
      .map(([version, time]) => ({
        version,
        committed_at: new Date(Number(time) * 1000).toISOString(),
      }));
    if (at === "commits") {
      const size = Number(url.searchParams.get("per_page"));
      const start = (Number(url.searchParams.get("page")) - 1) * size;
      return Response.json(history.slice(start, start + size));
    }
    const { listed, truncated } = restFileList(
      git(this.bare, ["ls-tree", "-z", at])
        .toString()
        .split("\0")
        .filter((line) => line !== "")
        .map((line): [string, string] => {
          const [, sha, name] = /^\S+ blob (\S+)\t(.*)$/.exec(line)!;
          return [name!, sha!];
        })
    );
    // 同じ中身は 1 回だけ読む (300 ファイルの Gist で git を 300 回起こさない)。
    const bodies = new Map<string, Buffer>();
    const files = Object.fromEntries(
      listed.map(([name, sha]) => {
        const body =
          bodies.get(sha) ?? git(this.bare, ["cat-file", "blob", sha]);
        bodies.set(sha, body);
        const rawUrl = `https://gist.example/x/${this.id}/raw/${sha}/${name}`;
        return [name, restFile(body, rawUrl, { base64 })];
      })
    );
    return Response.json({
      id: this.id,
      html_url: `https://gist.example/${this.id}`,
      owner: { id: ownerId },
      public: false,
      description: "",
      files,
      truncated,
      history,
    });
  }

  posts(): number {
    return this.requests.filter((request) => request.method === "POST").length;
  }

  readonly fetcher = (async (
    resource: Parameters<typeof fetch>[0],
    init?: RequestInit
  ): Promise<Response> => {
    const url = new URL(String(resource));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    this.requests.push({
      method,
      url: url.href,
      authorization: headers.get("authorization"),
    });
    const replaced = this.override?.(method) ?? null;
    if (replaced !== null) return replaced;

    if (
      method === "GET" &&
      url.pathname === `/${this.id}.git/info/refs` &&
      url.searchParams.get("service") === "git-receive-pack"
    ) {
      const refs = git(this.bare, [
        "receive-pack",
        "--stateless-rpc",
        "--advertise-refs",
        ".",
      ]);
      const body = concatBytes([
        pktLine("# service=git-receive-pack\n"),
        new TextEncoder().encode(FLUSH_PKT),
        refs,
      ]);
      return new Response(body, {
        headers: {
          "Content-Type": "application/x-git-receive-pack-advertisement",
        },
      });
    }
    if (
      method === "POST" &&
      url.pathname === `/${this.id}.git/git-receive-pack`
    ) {
      this.beforePost?.();
      const body = new Uint8Array(await new Response(init?.body).arrayBuffer());
      const result = git(
        this.bare,
        ["receive-pack", "--stateless-rpc", "."],
        body
      );
      return new Response(new Uint8Array(result), {
        headers: { "Content-Type": "application/x-git-receive-pack-result" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}
