/**
 * 偽 GitHub の Gist を、実際の Git のリポジトリで持つ (#1014)。
 *
 * Gist へ後から push する保存 (`GIST_PUSH_USER_IDS`) を E2E で通すには、本物と同じく
 * **版 = コミットの SHA** で、`<id>.git` に Git の Smart HTTP で push できる Gist が要る。
 * push の対象の利用者 (`FAKE_PUSH_VIEWERS`) の Gist だけをここで持ち、REST の作成・PATCH も
 * コミットを作って、その SHA を版にする。受け手は単体テスト (`apps/web/test/helpers/fake-gist.ts`)
 * と同じく実際の `git receive-pack --stateless-rpc`。
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { utf8OrNull } from "./rest-file.ts";

/** ファイルの中身。UTF-8 のテキストは文字列、それ以外 (画像など) はバイト列 (#1187)。 */
export type FileContent = string | Uint8Array;

const created: string[] = [];
process.on("exit", () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[], input?: Uint8Array | string): Buffer {
  return execFileSync("git", args, {
    cwd,
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      HOME: cwd,
      GIT_AUTHOR_NAME: "fake-github",
      GIT_AUTHOR_EMAIL: "fake-github@example.com",
      GIT_COMMITTER_NAME: "fake-github",
      GIT_COMMITTER_EMAIL: "fake-github@example.com",
    },
  });
}

/** pkt-line 1 行 (長さ 4 桁の 16 進 + 中身)。 */
function pktLine(text: string): Buffer {
  const body = Buffer.from(text);
  return Buffer.concat([
    Buffer.from((body.length + 4).toString(16).padStart(4, "0")),
    body,
  ]);
}

/** 1 つの版。 */
export interface GitRevision {
  readonly sha: string;
  readonly files: Readonly<Record<string, FileContent>>;
  /** コミットの時刻 (ISO 8601)。 */
  readonly committedAt: string;
}

/** Gist 1 つ分の裸のリポジトリ。ブランチは `main` の 1 本。 */
export class GistRepo {
  readonly dir = mkdtempSync(join(tmpdir(), "p5stage-fake-gist-"));

  /**
   * 読んだ版の中身。版の SHA が同じなら中身も同じなので、一度読めば足りる。覚えないと、版の並びを
   * 読むたびに全版の全ファイルぶん `git` を起こし (4 版で 0.3 秒ほど)、その間はこのサーバ全体が
   * 止まる。並列のテストが届くのをポーリングで待つだけで、待っている push が遅れる (#1195)。
   */
  readonly #files = new Map<string, Readonly<Record<string, FileContent>>>();

  constructor() {
    created.push(this.dir);
    git(this.dir, ["init", "--quiet", "--bare", "-b", "main"]);
  }

  /** 先端。まだ版が無ければ null。 */
  tip(): string | null {
    const out = git(this.dir, [
      "for-each-ref",
      "--format=%(objectname)",
      "refs/heads/main",
    ])
      .toString()
      .trim();
    return out === "" ? null : out;
  }

  /** REST の作成・PATCH の後の中身で、版を 1 つ積む。版の SHA を返す。 */
  commit(files: ReadonlyMap<string, FileContent>): string {
    const entries = [...files].map(([name, content]) => {
      const blob = git(this.dir, ["hash-object", "-w", "--stdin"], content)
        .toString()
        .trim();
      return `100644 blob ${blob}\t${name}\0`;
    });
    const tree = git(this.dir, ["mktree", "-z"], entries.join(""))
      .toString()
      .trim();
    const parent = this.tip();
    const sha = git(this.dir, [
      "commit-tree",
      tree,
      ...(parent === null ? [] : ["-p", parent]),
      "-m",
      "rest",
    ])
      .toString()
      .trim();
    git(this.dir, ["update-ref", "refs/heads/main", sha]);
    return sha;
  }

  /** 版の中身。 */
  filesAt(sha: string): Readonly<Record<string, FileContent>> {
    const known = this.#files.get(sha);
    if (known !== undefined) return known;
    const names = git(this.dir, ["ls-tree", "-z", "--name-only", sha])
      .toString()
      .split("\0")
      .filter((name) => name !== "");
    const files = Object.fromEntries(
      names.map((name) => {
        const bytes = git(this.dir, ["show", `${sha}:${name}`]);
        return [name, utf8OrNull(bytes) ?? bytes];
      })
    );
    this.#files.set(sha, files);
    return files;
  }

  /** 先端から古い順の手前まで、新しい順に並べた版。 */
  history(): GitRevision[] {
    if (this.tip() === null) return [];
    const lines = git(this.dir, ["log", "--format=%H %cI", "main"])
      .toString()
      .trim()
      .split("\n");
    return lines.map((line) => {
      const [sha = "", committedAt = ""] = line.split(" ");
      return { sha, committedAt, files: this.filesAt(sha) };
    });
  }

  /** `GET <id>.git/info/refs?service=git-receive-pack` の応答の本文。 */
  advertise(): Buffer {
    return Buffer.concat([
      pktLine("# service=git-receive-pack\n"),
      Buffer.from("0000"),
      git(this.dir, [
        "receive-pack",
        "--stateless-rpc",
        "--advertise-refs",
        ".",
      ]),
    ]);
  }

  /** `POST <id>.git/git-receive-pack` の応答の本文。 */
  receive(body: Buffer): Buffer {
    return git(this.dir, ["receive-pack", "--stateless-rpc", "."], body);
  }
}
