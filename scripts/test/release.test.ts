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
import { parse } from "yaml";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as release from "../release.mjs";

type Deployment = { sha: string; at: string };

const {
  CI_WORKFLOW,
  SCHEDULED_WORKFLOW,
  WEB_DEPLOY_STEP,
  deployJobName,
  deploymentOf,
  findDeployment,
  releasesNow,
} = release as {
  CI_WORKFLOW: string;
  SCHEDULED_WORKFLOW: string;
  WEB_DEPLOY_STEP: string;
  deployJobName: (sha: string) => string;
  deploymentOf: (run: unknown, jobs: unknown[]) => Deployment | null;
  findDeployment: (
    runs: unknown[],
    jobsOf: (run: { id: number }) => unknown[],
    before?: string
  ) => Deployment | null;
  releasesNow: (
    run: unknown,
    jobs: unknown[],
    read: {
      between: (sha: string, at: string) => string[];
      urgentShas: () => string[];
    }
  ) => boolean;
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

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
/** run の head_sha (main の先端)。反映した SHA とは別にしておき、取り違えを見つける。 */
const TIP = "f".repeat(40);

const CI = ".github/workflows/ci.yml";
const SCHEDULED = ".github/workflows/scheduled-deploy.yml";
/** #832 より前の deploy ジョブの名前 (SHA が無い)。 */
const OLD_JOB = "deploy (cloudflare workers)";

/** GitHub の REST API の run を真似る。終わった時刻は id 時 30 分。 */
function runOf(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    path: CI,
    event: "push",
    head_branch: "main",
    head_sha: TIP,
    updated_at: `2026-12-16T0${id}:30:00Z`,
    conclusion: "success",
    ...over,
  };
}

/**
 * 同じく jobs を真似た、反映の 1 ジョブを含む一覧。`web` は本体を出すステップの結論で、
 * undefined ならステップごと無い (deploy ジョブが途中で落ちた)。
 */
function jobsOf(
  name: string,
  {
    deploy = "success",
    web,
    at = "2026-12-16T01:00:00Z",
  }: { deploy?: string; web?: string; at?: string }
) {
  return [
    { name: "lint / typecheck / test / build", conclusion: "success" },
    {
      name,
      conclusion: deploy,
      steps: [
        { name: "Cloudflare の資格情報を確認", conclusion: "success" },
        ...(web === undefined
          ? []
          : [{ name: WEB_DEPLOY_STEP, conclusion: web, completed_at: at }]),
      ],
    },
  ];
}

const newJob = (sha: string) => `deploy / ${deployJobName(sha)}`;

describe("deploymentOf (#667 / #832)", () => {
  it("反映した SHA はジョブの名前から読む (run の head_sha = main の先端ではない)", () => {
    const jobs = jobsOf(newJob(SHA_A), { web: "success" });
    for (const run of [
      runOf(1),
      runOf(1, { path: SCHEDULED, event: "workflow_run" }),
      runOf(1, { path: SCHEDULED, event: "workflow_dispatch" }),
    ]) {
      expect(deploymentOf(run, jobs)).toEqual({
        sha: SHA_A,
        at: "2026-12-16T01:00:00Z",
      });
    }
  });

  it("名前に SHA の無い run は、#832 より前の CI のときだけ head_sha を反映した SHA とみなす", () => {
    const jobs = jobsOf(OLD_JOB, { web: "success" });
    expect(deploymentOf(runOf(1), jobs)?.sha).toBe(TIP);
    expect(
      deploymentOf(runOf(1, { path: SCHEDULED, event: "workflow_run" }), jobs)
    ).toBeNull();
  });

  it("資格情報が無い・直前に見送った run は、ジョブが成功でも選ばない", () => {
    // 以降のステップは skipped のままジョブは success で終わる
    expect(
      deploymentOf(runOf(1), jobsOf(newJob(SHA_A), { web: "skipped" }))
    ).toBeNull();
  });

  it("deploy ジョブが落ちた・本体のステップまで進まなかった run は選ばない", () => {
    for (const web of ["success", "failure", "skipped", undefined]) {
      expect(
        deploymentOf(
          runOf(1),
          jobsOf(newJob(SHA_A), { deploy: "failure", web })
        )
      ).toBeNull();
    }
  });

  it("deploy ジョブが無い・ジョブごと skip された run は選ばない", () => {
    expect(deploymentOf(runOf(1), [])).toBeNull();
    expect(
      deploymentOf(runOf(1), [{ name: "deploy", conclusion: "skipped" }])
    ).toBeNull();
  });

  it("PR の CI・main 以外の枝・関係ない workflow は数えない", () => {
    const jobs = jobsOf(newJob(SHA_A), { web: "success" });
    for (const over of [
      { event: "pull_request" },
      { head_branch: "feat/x" },
      { path: SCHEDULED, event: "workflow_dispatch", head_branch: "feat/x" },
      { path: ".github/workflows/other.yml" },
    ]) {
      expect(deploymentOf(runOf(1, over), jobs)).toBeNull();
    }
  });

  it("やり直した run は、失敗した分があっても反映した分の中で最後のものを選ぶ", () => {
    expect(
      deploymentOf(runOf(1), [
        ...jobsOf(newJob(SHA_A), { web: "success" }),
        ...jobsOf(newJob(SHA_A), {
          web: "success",
          at: "2026-12-16T02:00:00Z",
        }),
        ...jobsOf(newJob(SHA_A), { deploy: "failure", web: "failure" }),
      ])?.at
    ).toBe("2026-12-16T02:00:00Z");
  });
});

describe("findDeployment (#667 / #832)", () => {
  const reader = (jobs: Record<number, ReturnType<typeof jobsOf>>) => {
    const viewed: number[] = [];
    const read = (run: { id: number }) => {
      viewed.push(run.id);
      const found = jobs[run.id];
      if (found === undefined) throw new Error(`run ${run.id} は無い`);
      return found;
    };
    return { read, viewed };
  };
  const shipped = (sha: string, time: string) =>
    jobsOf(newJob(sha), { web: "success", at: `2026-12-16T${time}Z` });

  it("最新の run が反映していなければ、その前に実際に出した SHA を選ぶ", () => {
    const { read, viewed } = reader({
      3: jobsOf(newJob(SHA_C), { web: "skipped" }),
      2: shipped(SHA_B, "02:20:00"),
      1: shipped(SHA_A, "01:20:00"),
    });
    expect(findDeployment([runOf(3), runOf(2), runOf(1)], read)?.sha).toBe(
      SHA_B
    );
    // 見つけた時刻より前に終わった run は見に行かない
    expect(viewed).toEqual([3, 2]);
  });

  it("run の並びではなく、本体を出し終えた時刻で選ぶ (2 つの workflow をまたぐ)", () => {
    const emergency = runOf(1, {
      path: SCHEDULED,
      event: "workflow_dispatch",
      updated_at: "2026-12-16T05:00:00Z",
    });
    const { read } = reader({
      1: shipped(SHA_A, "04:50:00"),
      4: shipped(SHA_B, "04:20:00"),
    });
    expect(findDeployment([runOf(4), emergency], read)?.sha).toBe(SHA_A);
  });

  it("後から終わった run の中の反映が古ければ、新しい反映を選ぶ", () => {
    // CI は反映の後に ci-gate などが続く。終わりが後でも、反映は先のことがある
    const { read } = reader({
      5: shipped(SHA_A, "03:00:00"),
      4: shipped(SHA_B, "04:00:00"),
    });
    expect(findDeployment([runOf(5), runOf(4)], read)?.sha).toBe(SHA_B);
  });

  it("before を渡すと、それより前の反映を選ぶ", () => {
    const { read } = reader({
      2: shipped(SHA_B, "02:20:00"),
      1: shipped(SHA_A, "01:20:00"),
    });
    expect(
      findDeployment([runOf(2), runOf(1)], read, "2026-12-16T02:20:00Z")?.sha
    ).toBe(SHA_A);
  });

  it("どの run も本体を本番へ出していなければ null (タグを作らない)", () => {
    const { read } = reader({
      2: jobsOf(newJob(SHA_B), { web: "skipped" }),
      1: jobsOf(newJob(SHA_A), { deploy: "failure", web: "failure" }),
    });
    expect(findDeployment([runOf(2), runOf(1)], read)).toBeNull();
    expect(findDeployment([], read)).toBeNull();
  });
});

describe("releasesNow (release:now — #832)", () => {
  /** range は反映に含まれるコミット、urgent は急ぎの PR の merge コミット。 */
  const read = (range: string[], urgent: string[]) => ({
    between: (sha: string) => {
      expect(sha).toBe(SHA_B);
      return range;
    },
    urgentShas: () => urgent,
  });
  const reflected = jobsOf(newJob(SHA_B), { web: "success" });
  const scheduled = runOf(1, { path: SCHEDULED, event: "workflow_run" });

  it("マージのたびの反映: 反映した PR が急ぎなら出す", () => {
    const run = runOf(1, { head_sha: SHA_B });
    expect(releasesNow(run, reflected, read([SHA_B], [SHA_B]))).toBe(true);
    expect(releasesNow(run, reflected, read([SHA_B], [SHA_C]))).toBe(false);
    expect(releasesNow(run, reflected, read([SHA_B], []))).toBe(false);
  });

  it("日次の反映枠: まとめて出た途中の PR が急ぎでも出し、まだ出ていない先端の PR では出さない", () => {
    const range = [SHA_A, SHA_B];
    expect(releasesNow(scheduled, reflected, read(range, [SHA_A]))).toBe(true);
    // run の head_sha (TIP) の PR が急ぎでも、反映したのは SHA_B まで
    expect(releasesNow(scheduled, reflected, read(range, [TIP]))).toBe(false);
  });

  it("反映しなかった run (時間指定のときの CI・見送り) では、急ぎの PR があっても出さない", () => {
    const all = read([SHA_B], [SHA_B, TIP]);
    expect(
      releasesNow(runOf(1), [{ name: "deploy", conclusion: "skipped" }], all)
    ).toBe(false);
    expect(
      releasesNow(scheduled, jobsOf(newJob(SHA_B), { web: "skipped" }), all)
    ).toBe(false);
  });

  it("失敗で終わった run・PR の CI では出さない", () => {
    const all = read([SHA_B], [SHA_B]);
    for (const over of [{ conclusion: "failure" }, { event: "pull_request" }]) {
      expect(releasesNow(runOf(1, over), reflected, all)).toBe(false);
    }
  });
});

describe("ワークフローとスクリプトの整合 (#667 / #832)", () => {
  const read = (name: string) =>
    readFileSync(
      fileURLToPath(
        new URL(`../../.github/workflows/${name}`, import.meta.url)
      ),
      "utf8"
    );

  it("deploy.yml のジョブとステップの名前が release.mjs と揃っている", () => {
    const { jobs } = parse(read("deploy.yml"));
    expect(jobs.deploy.name).toBe(deployJobName("${{ inputs.sha }}"));
    expect(jobs.deploy.steps.map((s: { name?: string }) => s.name)).toContain(
      WEB_DEPLOY_STEP
    );
  });

  it("release.yml は本番に出た SHA と急ぎの判定を release.mjs に任せる", () => {
    const body = read("release.yml");
    expect(body).toContain("node scripts/release.mjs deployed-sha");
    expect(body).toContain("node scripts/release.mjs releases-now");
    expect(body).not.toContain('.conclusion == "success"');
    // 完了した run の head_sha を反映した SHA とみなさない
    expect(body).not.toContain("workflow_run.head_sha");
  });

  it("release.yml は、反映する workflow の両方の完了で起きる", () => {
    const { on } = parse(read("release.yml"));
    expect(on.workflow_run.workflows).toEqual([
      parse(read(CI_WORKFLOW)).name,
      parse(read(SCHEDULED_WORKFLOW)).name,
    ]);
  });
});
