/**
 * `release.mjs` の版の決め方とノートの組み方 (#281 / ADR 0049)。
 *
 * 一時ディレクトリに git リポジトリを作り、squash の題を空のコミットで積んで、
 * スクリプトを `--root` でそこへ向けて走らせる。
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as release from "../release.mjs";

const { DEPLOY_JOB, WEB_DEPLOY_STEP, deployedSha, findDeployedSha } =
  release as {
    DEPLOY_JOB: string;
    WEB_DEPLOY_STEP: string;
    deployedSha: (run: unknown) => string | null;
    findDeployedSha: (
      ids: string[],
      view: (id: string) => unknown
    ) => string | null;
  };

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

/**
 * `gh run view --json headSha,jobs` の形を真似た CI の run。`web` は本体を出すステップの結論で、
 * undefined ならステップごと無い (deploy ジョブが途中で落ちた・古い形の run)。
 */
function ciRun(
  headSha: string,
  { deploy = "success", web }: { deploy?: string; web?: string }
) {
  const steps = [
    { name: "Cloudflare の資格情報を確認", conclusion: "success" },
    ...(web === undefined ? [] : [{ name: WEB_DEPLOY_STEP, conclusion: web }]),
  ];
  return {
    headSha,
    jobs: [
      { name: "verify", conclusion: "success", steps: [] },
      { name: DEPLOY_JOB, conclusion: deploy, steps },
    ],
  };
}

describe("deployedSha (#667)", () => {
  it("本体を出すステップが成功した run は、その SHA を返す", () => {
    expect(deployedSha(ciRun("aaa", { web: "success" }))).toBe("aaa");
  });

  it("資格情報が無くてデプロイを飛ばした run は、ジョブが成功でも選ばない", () => {
    // guard が ready=false を出すと、以降のステップは skipped のままジョブは success で終わる
    expect(deployedSha(ciRun("aaa", { web: "skipped" }))).toBeNull();
  });

  it("deploy ジョブが落ちた・本体のステップまで進まなかった run は選ばない", () => {
    expect(
      deployedSha(ciRun("aaa", { deploy: "failure", web: "failure" }))
    ).toBeNull();
    expect(
      deployedSha(ciRun("aaa", { deploy: "failure", web: "skipped" }))
    ).toBeNull();
    expect(deployedSha(ciRun("aaa", { deploy: "failure" }))).toBeNull();
  });

  it("deploy ジョブが無い run は選ばない", () => {
    expect(deployedSha({ headSha: "aaa", jobs: [] })).toBeNull();
  });
});

describe("findDeployedSha (#667)", () => {
  const viewer = (runs: Record<string, ReturnType<typeof ciRun>>) => {
    const viewed: string[] = [];
    const view = (id: string) => {
      viewed.push(id);
      const r = runs[id];
      if (r === undefined) throw new Error(`run ${id} は無い`);
      return r;
    };
    return { view, viewed };
  };

  it("最新の run がデプロイを飛ばしていたら、その前に本体を実際に出した SHA を選ぶ", () => {
    const { view, viewed } = viewer({
      "3": ciRun("ccc", { web: "skipped" }),
      "2": ciRun("bbb", { web: "success" }),
      "1": ciRun("aaa", { web: "success" }),
    });
    expect(findDeployedSha(["3", "2", "1"], view)).toBe("bbb");
    // 見つけたら、それより古い run は見に行かない
    expect(viewed).toEqual(["3", "2"]);
  });

  it("どの run も本体を本番へ出していなければ null (タグを作らない)", () => {
    const { view } = viewer({
      "2": ciRun("bbb", { web: "skipped" }),
      "1": ciRun("aaa", { deploy: "failure", web: "failure" }),
    });
    expect(findDeployedSha(["2", "1"], view)).toBeNull();
    expect(findDeployedSha([], view)).toBeNull();
  });
});

describe("ワークフローとスクリプトの整合 (#667)", () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

  it("ci.yml の deploy ジョブとステップの名前が release.mjs と揃っている", () => {
    const ci = read("../../.github/workflows/ci.yml");
    const deployJob =
      /\n {2}deploy:\n([\s\S]*?)\n {2}[\w-]+:\n/.exec(ci)?.[1] ?? "";
    expect(deployJob).toContain(`name: ${DEPLOY_JOB}`);
    expect(deployJob).toContain(`- name: ${WEB_DEPLOY_STEP}`);
  });

  it("release.yml は本番に出た SHA を release.mjs で選ぶ (ジョブの成否だけで選ばない)", () => {
    const release = read("../../.github/workflows/release.yml");
    expect(release).toContain("node scripts/release.mjs deployed-sha");
    expect(release).not.toContain('.conclusion == "success"');
  });
});
