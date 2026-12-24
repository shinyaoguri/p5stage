/**
 * Dev への自動配信 (#1190 / ADR 1190)。見るのは、**意図しない版や移行が出ない**こと — 検査に落ちた版・
 * 古い版・凍結中・承認の無い移行・移行に失敗した後の配信。GitHub と Cloudflare は偽物に差し替える。
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  changedRoutes,
  choose,
  deployWorkers,
  deployJobName,
  DEPLOY_STEP,
  INFRA_STEP,
  MIGRATE_STEP,
  migrateJobName,
  pendingMigrations,
  readState,
  withoutPromotions,
  type Run,
} from "../deploy-dev";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { deploymentOf } from "../release.mjs";

const [A, B, C, D] = ["a", "b", "c", "d"].map((c) => c.repeat(40)) as [
  string,
  string,
  string,
  string,
];

const devRun = (
  name: string,
  step: string,
  at: string | null,
  conclusion = "success",
  more: Partial<Run> = {}
): Run => ({
  path: ".github/workflows/deploy-dev.yml@refs/heads/main",
  head_branch: "main",
  head_sha: D,
  display_title: "Deploy Dev",
  jobs: [{ name, steps: [{ name: step, conclusion, completed_at: at }] }],
  ...more,
});
const infraRun = (operation: string, sha: string, at: string): Run =>
  devRun("apply", INFRA_STEP, at, "success", {
    path: ".github/workflows/dev-infra.yml",
    head_sha: sha,
    display_title: `Dev ${operation} @ ${sha}`,
  });

describe("Dev に出ている版の記録", () => {
  it("初回開設は配信と移行の両方、単独の移行は移行だけに数える", () => {
    const first = infraRun("bootstrap", A, "2026-12-20T17:34:00Z");
    expect(readState([first])).toEqual({ deployed: A, migrated: A });
    expect(
      readState([infraRun("migrate", B, "2026-12-21T00:00:00Z"), first])
    ).toEqual({ deployed: A, migrated: B });
  });

  it("対象はジョブの名前から読み、終わった時刻の新しい方を採る", () => {
    const runs = [
      devRun(deployJobName(B), DEPLOY_STEP, "2026-12-23T01:00:00Z"),
      devRun(deployJobName(C), DEPLOY_STEP, "2026-12-23T02:00:00Z"),
      devRun(migrateJobName(B), MIGRATE_STEP, "2026-12-23T00:30:00Z"),
      infraRun("bootstrap", A, "2026-12-20T17:34:00Z"),
    ];
    expect(readState(runs)).toEqual({ deployed: C, migrated: B });
    expect(readState(runs.reverse())).toEqual({ deployed: C, migrated: B });
  });

  it("見送り・失敗・実行中・main 以外・別の workflow を数えない", () => {
    const at = "2026-12-23T01:00:00Z";
    const name = deployJobName(B);
    for (const run of [
      devRun(name, DEPLOY_STEP, at, "skipped"),
      devRun(name, DEPLOY_STEP, at, "failure"),
      devRun(name, DEPLOY_STEP, null),
      devRun(name, "別のステップ", at),
      devRun("dev deploy @ ", DEPLOY_STEP, at),
      devRun(name, DEPLOY_STEP, at, "success", { head_branch: "feat/x" }),
      devRun(name, DEPLOY_STEP, at, "success", {
        path: ".github/workflows/ci.yml",
      }),
    ])
      expect(readState([run])).toEqual({ deployed: null, migrated: null });
  });

  it("Dev の成功は、本番に出た記録 (タグと Release の根拠) にならない", () => {
    for (const path of [
      ".github/workflows/deploy-dev.yml",
      ".github/workflows/ci.yml",
    ])
      expect(
        deploymentOf(
          { path, event: "push", head_branch: "main", head_sha: B },
          [
            {
              name: deployJobName(B),
              conclusion: "success",
              steps: [
                {
                  name: "web (本体) をデプロイ",
                  conclusion: "success",
                  completed_at: "2026-12-23T01:00:00Z",
                },
              ],
            },
          ]
        )
      ).toBeNull();
  });
});

describe("配る版の選び方", () => {
  // main は新しい順に D C B A。Dev には A が出ている。
  const main = [D, C, B, A];
  const source = (ok: string[]) => ({
    history: (until: string | null) =>
      until === null ? main : main.slice(0, main.indexOf(until) + 1),
    passed: (sha: string) => ok.includes(sha),
  });
  const at = (deployed: string | null) => ({ deployed, migrated: A });

  it("検査を全部通った最新を選ぶ。先端が途中や失敗なら、通った版までさかのぼる", () => {
    expect(choose("", at(A), source([A, B, C, D]))).toMatchObject({ sha: D });
    expect(choose("", at(A), source([A, B]))).toMatchObject({ sha: B });
  });

  it("読み取り元が本番の版も返しても、Dev に出ている版を基準にする", () => {
    // deploy-plan.mjs の fromGitHub は、本番の版を返す deployed も持つ。
    const production = { ...source(main), deployed: () => D };
    expect(choose("", at(A), production)).toMatchObject({ go: true, sha: D });
  });

  it("古い版へ戻さず、同じ版も配り直さない", () => {
    expect(choose("", at(C), source([A, B, C])).go).toBe(false);
    expect(choose("", at(D), source(main)).go).toBe(false);
  });

  it("凍結中は配らない。記録が無ければ止める", () => {
    expect(choose("2027-01-20 の授業", at(A), source(main)).go).toBe(false);
    expect(() => choose("", at(null), source(main))).toThrow("記録");
  });

  it("承認待ちの間に main が進んでも、確かめ直すのは決めた版だけ", () => {
    expect(choose("", at(A), source(main), B)).toMatchObject({
      go: true,
      sha: B,
    });
    // 待つ間に凍結した・別の経路で新しい版が出た・検査に落ちた版。
    expect(choose("1", at(A), source(main), B).go).toBe(false);
    expect(choose("", at(C), source(main), B).go).toBe(false);
    expect(choose("", at(A), source([A, C, D]), B).go).toBe(false);
  });
});

it("昇格のファイルだけを足したコミットは、新しい版として配らない (#1250)", () => {
  const files: Record<string, string> = {
    [D]: ".github/promotions/x.json\n",
    [C]: ".github/promotions/x.json\napps/web/a.ts\n",
    [B]: ".github/promotions/x.json\n",
  };
  const git = (args: string[]) => ({ status: 0, stdout: files[args.at(-1)!]! });
  // Dev に出ている B は、前後を比べる基準なので残す。
  expect(withoutPromotions(() => [D, C, B], git)(B)).toEqual([C, B]);
  expect(withoutPromotions(() => null, git)(B)).toBeNull();
  // 読めないときは、候補から外さない。
  expect(
    withoutPromotions(
      () => [D, B],
      () => ({ status: 128, stdout: "" })
    )(B)
  ).toEqual([D, B]);
});

describe("移行の承認が要るか", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function repository() {
    dir = mkdtempSync(join(tmpdir(), "p5stage-deploy-dev-"));
    const run = (...args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    run("init", "-q", "-b", "main");
    const commit = (path: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), path);
      run("add", "-A");
      run(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-q",
        "-m",
        path
      );
      return run("rev-parse", "HEAD");
    };
    const git = (args: string[]) => {
      const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
      return { status: r.status, stdout: r.stdout };
    };
    return { commit, git };
  }

  it("当てた版から移行が増えたときだけ、そのファイルを挙げて承認を求める", () => {
    const { commit, git } = repository();
    const base = commit("apps/web/migrations/0001_a.sql");
    const code = commit("apps/web/src/x.ts");
    const other = commit("apps/stats/migrations/0001_s.sql");
    const next = commit("apps/web/migrations/0002_b.sql");
    const after = commit("apps/web/src/y.ts");
    const none = { needed: false, files: [] };
    expect(pendingMigrations(code, base, git)).toEqual(none);
    expect(pendingMigrations(other, base, git)).toEqual(none);
    for (const sha of [next, after])
      expect(pendingMigrations(sha, base, git)).toEqual({
        needed: true,
        files: ["apps/web/migrations/0002_b.sql"],
      });
    expect(pendingMigrations(after, next, git)).toEqual(none);
    // 移行だけを先に当てた後に、それより前の版を配る。
    expect(pendingMigrations(code, next, git)).toEqual(none);
  });

  it("当てた版が分からなければ、承認を求める側に倒す", () => {
    const { commit, git } = repository();
    const sha = commit("apps/web/migrations/0001_a.sql");
    for (const migrated of [null, "f".repeat(40)])
      expect(pendingMigrations(sha, migrated, git).needed).toBe(true);
  });
});

describe("Dev の Worker を配信する", () => {
  const PREVIEW = "apps/preview/wrangler.dev.jsonc";
  const WEB = "apps/web/dist/server/wrangler.json";
  const routes = [{ pattern: "x-dev.p5stage.org/*", zone_name: "p5stage.org" }];
  let root = "";
  const put = (path: string, config: object) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), "// 注記\n" + JSON.stringify(config));
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "p5stage-deploy-dev-"));
    put(PREVIEW, {
      name: "preview",
      main: "./a.ts",
      routes,
      workers_dev: false,
    });
    put(WEB, { name: "web", main: "b.mjs", routes, workers_dev: false });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("preview → web の順に、ルートだけを外した設定で出す (#1205)", () => {
    const calls: { dir: string; rest: string[]; config: unknown }[] = [];
    deployWorkers(
      "dev",
      B,
      ([command, flag, path, ...rest]) => {
        expect([command, flag]).toEqual(["deploy", "--config"]);
        const config = JSON.parse(readFileSync(path!, "utf8"));
        calls.push({ dir: dirname(path!), rest, config });
      },
      root
    );
    // main などの相対パスが変わらないよう、元の設定と同じ場所に置く。
    expect(calls).toEqual([
      {
        dir: join(root, dirname(PREVIEW)),
        rest: ["--message", B],
        config: { name: "preview", main: "./a.ts", workers_dev: false },
      },
      {
        dir: join(root, dirname(WEB)),
        rest: ["--message", B],
        config: { name: "web", main: "b.mjs", workers_dev: false },
      },
    ]);
    for (const { dir } of calls)
      expect(readdirSync(dir).filter((f) => f.startsWith("wrangler."))).toEqual(
        [basename(dir === calls[0]!.dir ? PREVIEW : WEB)]
      );
  });

  it("途中で落ちたら web を出さない", () => {
    let count = 0;
    expect(() =>
      deployWorkers(
        "dev",
        B,
        () => {
          count++;
          throw Error("preview");
        },
        root
      )
    ).toThrow("preview");
    expect(count).toBe(1);
  });

  it("workers.dev を閉じる指定が無ければ、どちらも出さない", () => {
    // routes が空だと、wrangler は指定の無い workers.dev を開く。
    put(WEB, { name: "web", routes });
    let count = 0;
    expect(() => deployWorkers("dev", B, () => count++, root)).toThrow(
      "workers_dev"
    );
    expect(count).toBe(0);
  });

  it("Dev に出ている版からルートが変わったアプリを挙げる", () => {
    const show =
      (web: unknown, status = 0) =>
      (args: string[]) => ({
        status,
        stdout: JSON.stringify({
          routes: args[1] === `${B}:apps/web/wrangler.dev.jsonc` ? web : routes,
        }),
      });
    expect(changedRoutes("dev", A, B, show(routes))).toEqual([]);
    expect(changedRoutes("dev", A, B, show([]))).toEqual(["web"]);
    // 読めないときは、変わったものとして知らせる。
    expect(changedRoutes("dev", A, B, show(routes, 128))).toEqual([
      "preview",
      "web",
    ]);
  });
});

describe("ワークフローの形", () => {
  const read = (name: string) =>
    readFileSync(`.github/workflows/${name}`, "utf8");
  const body = read("deploy-dev.yml");
  const wf = parse(body);
  type Step = { name?: string; run?: string; if?: string };
  const step = (job: string, name: string) =>
    wf.jobs[job].steps.find((s: Step) => s.name === name);

  it("記録に使うジョブとステップの名前がスクリプトと揃っている", () => {
    const sha = "${{ needs.plan.outputs.sha }}";
    expect(wf.jobs.migrate.name).toBe(migrateJobName(sha));
    expect(wf.jobs.deploy.name).toBe(deployJobName(sha));
    expect(step("migrate", MIGRATE_STEP).run).toBe(
      "node scripts/deploy-dev.ts migrate"
    );
    expect(step("deploy", DEPLOY_STEP).run).toBe(
      "node scripts/deploy-dev.ts deploy"
    );
    expect(
      parse(read("dev-infra.yml")).jobs.apply.steps.map((s: Step) => s.name)
    ).toContain(INFRA_STEP);
  });

  it("main の CI の完了で起き、Dev の開設と同じ列に並ぶ", () => {
    expect(wf.on.workflow_run).toEqual({
      workflows: [parse(read("ci.yml")).name],
      types: ["completed"],
      branches: ["main"],
    });
    expect(wf.concurrency).toEqual(parse(read("dev-infra.yml")).concurrency);
    expect(wf.jobs.plan.if).toContain("workflow_run.event == 'push'");
    expect(wf.jobs.plan.if).toContain("run_attempt == '1'");
  });

  it("移行は dev-infra の承認の後だけ。移行が要るなら、その成功なしに配らない", () => {
    expect(wf.jobs.migrate.environment).toBe("dev-infra");
    expect(wf.jobs.deploy.environment).toBe("dev");
    expect(wf.jobs.deploy.needs).toEqual(["plan", "migrate"]);
    const allowed = (go: string, migrate: string, result: string) =>
      new Function(
        "needs",
        "cancelled",
        "return " + wf.jobs.deploy.if.replaceAll("==", "===")
      )(
        { plan: { outputs: { go, migrate } }, migrate: { result } },
        () => false
      );
    expect(allowed("true", "true", "success")).toBe(true);
    expect(allowed("true", "false", "skipped")).toBe(true);
    for (const result of ["failure", "cancelled", "skipped"])
      expect(allowed("true", "true", result), result).toBe(false);
    expect(allowed("false", "", "skipped")).toBe(false);
    expect(allowed("true", "", "skipped")).toBe(false);
  });

  it("凍結などで見送ったら、配信を飛ばす", () => {
    expect(step("deploy", DEPLOY_STEP).if).toBe(
      "steps.confirm.outputs.go == 'true'"
    );
  });

  it("資格情報は使うステップだけに渡し、本番や移行用のものを混ぜない", () => {
    expect(body).not.toMatch(
      /secrets\.CLOUDFLARE_|secrets: inherit|continue-on-error/
    );
    expect(JSON.stringify(wf.jobs.plan)).not.toContain("secrets.");
    for (const [job, name, prefix] of [
      ["migrate", MIGRATE_STEP, "secrets.DEV_INFRA_"],
      ["deploy", DEPLOY_STEP, "secrets.DEV_"],
    ] as const) {
      const others = wf.jobs[job].steps.filter((s: Step) => s.name !== name);
      expect(JSON.stringify(others)).not.toContain("secrets.");
      expect(JSON.stringify(wf.jobs[job].env ?? {})).not.toContain("secrets.");
      const env = JSON.stringify(step(job, name).env);
      expect(env.match(/secrets\.\w+/g)).toHaveLength(2);
      for (const used of env.match(/secrets\.\w+/g)!)
        expect(used.startsWith(prefix)).toBe(true);
    }
    expect(JSON.stringify(wf.jobs.deploy)).not.toContain("DEV_INFRA_");
  });
});
