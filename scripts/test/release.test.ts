/**
 * `release.mjs` の版の決め方とノートの組み方 (#281 / ADR 0049)。
 *
 * 一時ディレクトリに git リポジトリを作り、squash の題を空のコミットで積んで、
 * スクリプトを `--root` でそこへ向けて走らせる。
 */

import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../release.mjs", import.meta.url));

/** 手元の git の設定 (署名・フックなど) に左右されないよう、最小の環境で走らせる。 */
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "release-"));
  git("init", "-q", "-b", "main");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function git(...args: string[]): string {
  const r = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

/** 題を 1 件ずつ空のコミットで積み、最後のコミットの SHA を返す。 */
function commit(...titles: string[]): string {
  for (const title of titles) {
    git("commit", "-q", "--allow-empty", "-m", title);
  }
  return git("rev-parse", "HEAD");
}

function run(command: string, sha: string, ...extra: string[]) {
  const r = spawnSync(
    process.execPath,
    [SCRIPT, command, sha, "--root", root, ...extra],
    { encoding: "utf8", env: { ...GIT_ENV, GITHUB_REPOSITORY: "" } }
  );
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe("next-version", () => {
  it("タグが無い初回は v0.0.0 を起点にする (feat があれば v0.1.0)", () => {
    const sha = commit("chore: 雛形 (#1)", "feat(web): 一覧 (#2)");
    expect(run("next-version", sha)).toMatchObject({
      status: 0,
      out: "v0.1.0\n",
    });
  });

  it("0.x の間は feat で minor を上げ、patch を 0 に戻す", () => {
    commit("feat: 最初 (#1)");
    git("tag", "v0.3.2");
    const sha = commit("fix: 直す (#2)", "feat(web): 足す (#3)");
    expect(run("next-version", sha).out).toBe("v0.4.0\n");
  });

  it("fix と perf だけなら patch を上げる", () => {
    commit("feat: 最初 (#1)");
    git("tag", "v0.3.2");
    const sha = commit("fix(preview): 直す (#2)", "perf: 速く (#3)");
    expect(run("next-version", sha).out).toBe("v0.3.3\n");
  });

  it("0.x の間は破壊的変更 (`!`) でも minor に留める", () => {
    commit("feat: 最初 (#1)");
    git("tag", "v0.3.2");
    const sha = commit("refactor(web)!: 形を変える (#2)");
    expect(run("next-version", sha).out).toBe("v0.4.0\n");
  });

  it("feat / fix / perf / 破壊的変更が無ければ見送る (終了コード 2)", () => {
    commit("feat: 最初 (#1)");
    git("tag", "v0.1.0");
    const sha = commit(
      "docs: 書く (#2)",
      "ci: 回す (#3)",
      "test: 確かめる (#4)"
    );
    const { status, out, err } = run("next-version", sha);
    expect(status).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("出さない");
  });

  it("前の版のタグそのものなら見送る (同じ SHA に 2 度打たない)", () => {
    const sha = commit("feat: 最初 (#1)");
    git("tag", "v0.1.0");
    expect(run("next-version", sha).status).toBe(2);
  });

  it("起点は semver で最大のタグ (文字列の並びではない)", () => {
    commit("feat: 1 (#1)");
    git("tag", "v0.9.0");
    commit("feat: 2 (#2)");
    git("tag", "v0.10.0");
    git("tag", "not-a-version");
    const sha = commit("fix: 3 (#3)");
    expect(run("next-version", sha).out).toBe("v0.10.1\n");
  });

  it("前の版より古い SHA (本番を巻き戻した) なら見送る", () => {
    const old = commit("feat: 1 (#1)");
    commit("feat: 2 (#2)");
    git("tag", "v0.2.0");
    const { status, err } = run("next-version", old);
    expect(status).toBe(2);
    expect(err).toContain("v0.2.0 の後にない");
  });

  it("コミットでない SHA は誤りとして止まる (見送りと区別する)", () => {
    commit("feat: 1 (#1)");
    const { status } = run("next-version", "0".repeat(40));
    expect(status).not.toBe(0);
    expect(status).not.toBe(2);
  });
});

describe("notes", () => {
  it("破壊的変更 / 新機能 / 修正 / 性能の順に分け、残りは件数と compare のリンクにする", () => {
    commit("feat: 最初 (#1)");
    git("tag", "v0.1.0");
    const sha = commit(
      "fix(web): 直す (#2)",
      "docs: 書く (#3)",
      "perf: 速く (#4)",
      "feat(studios)!: 呼び方を変える (#5)",
      "feat(web): 足す (#6)",
      "ci: 回す (#7)"
    );
    const { status, out } = run("notes", sha, "--repo", "owner/repo");
    expect(status).toBe(0);
    expect(out).toContain(`本番に出た SHA: \`${sha}\``);

    const order = ["## 破壊的変更", "## 新機能", "## 修正", "## 性能"].map(
      (h) => out.indexOf(h)
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    // 破壊的変更は新機能に重ねて並べない
    const features = out.slice(order[1], order[2]);
    expect(features).toContain("- feat(web): 足す (#6)");
    expect(features).not.toContain("呼び方を変える");
    expect(out).toContain("- feat(studios)!: 呼び方を変える (#5)");

    expect(out).not.toContain("docs: 書く");
    expect(out).toContain("ほか 2 件");
    expect(out).toContain(
      "https://github.com/owner/repo/compare/v0.1.0...v0.2.0"
    );
  });

  it("最初の版は compare ではなくその版までのコミットへリンクし、空の節は出さない", () => {
    const sha = commit("fix: 直す (#1)");
    const { out } = run("notes", sha, "--repo", "owner/repo");
    expect(out).toContain("https://github.com/owner/repo/commits/v0.0.1");
    expect(out).toContain("## 修正");
    expect(out).not.toContain("## 新機能");
    expect(out).not.toContain("ほか");
  });

  it("出すものが無ければ notes も見送る", () => {
    const sha = commit("docs: 書く (#1)");
    expect(run("notes", sha).status).toBe(2);
  });
});
