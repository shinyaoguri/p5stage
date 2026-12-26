/**
 * Beta への配信 (#1249 / ADR 1249)。Beta は本番の D1 を使うので、見るのは**承認していない版や移行が本番の
 * データに届かない**こと。GitHub と Cloudflare は偽物に差し替える。
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  checkRequest,
  choose,
  deployBeta,
  readBookmark,
  unappliedMigrations,
} from "../deploy-beta";
import {
  BETA_STEP as DEPLOY_STEP,
  betaJobName as deployJobName,
  findDeployed,
  // @ts-expect-error -- JS のスクリプト (型定義を持たない)。
} from "../promotion.mjs";
import { checkApproval, checkApprovalPolicy } from "../dev-infra";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import { deploymentOf } from "../release.mjs";

const [A, B, C, D] = ["a", "b", "c", "d"].map((c) => c.repeat(40)) as [
  string,
  string,
  string,
  string,
];

describe("配る版の選び方", () => {
  // main は新しい順に D C B A。Dev には C と A が出たことがあり、いまは C。
  const main = [D, C, B, A];
  const onDev = (wanted?: string) =>
    wanted === undefined ? C : [C, A].includes(wanted) ? wanted : null;
  const source = (ok = main) => ({
    history: (until: string | null) =>
      until === null ? main : main.slice(0, main.indexOf(until) + 1),
    passed: (sha: string) => ok.includes(sha),
  });

  it("指定が無ければ Dev に出ている版を選び、main の先端は選ばない", () => {
    expect(choose("", "", onDev, A, source())).toEqual({
      sha: C,
      operation: "deploy",
    });
  });

  it("Beta に出した記録が無いときだけ、初回の開設として扱う", () => {
    expect(choose("", A, onDev, null, source())).toEqual({
      sha: A,
      operation: "bootstrap",
    });
  });

  it("同じ版の出し直しは通し、古い版へは戻さない", () => {
    expect(choose("", C, onDev, C, source()).sha).toBe(C);
    expect(() => choose("", A, onDev, C, source())).toThrow("新しい");
  });

  it("Dev に出ていない版・検査に落ちた版・凍結中・短い SHA を断る", () => {
    for (const sha of [B, D])
      expect(() => choose("", sha, onDev, A, source())).toThrow("Dev");
    expect(() => choose("", "", () => null, A, source())).toThrow("Dev");
    expect(() => choose("", C, onDev, A, source([A, D]))).toThrow("ci-gate");
    expect(() => choose("授業", C, onDev, A, source())).toThrow("凍結");
    expect(() => choose("", "ccccccc", onDev, A, source())).toThrow("40 桁");
  });
});

describe("出した記録", () => {
  const job = (sha: string, conclusion: string | null = "success") => ({
    name: deployJobName(sha),
    steps: [{ name: DEPLOY_STEP, conclusion }],
  });
  const find = (jobs: ReturnType<typeof job>[][], wanted?: string) =>
    findDeployed(
      jobs.map((_, id) => ({ id })),
      (id: number) => jobs[id]!,
      deployJobName,
      DEPLOY_STEP,
      wanted
    )?.sha ?? null;

  it("出したステップが成功した、いちばん新しい run の版を採る", () => {
    expect(
      find([[], [job(D, "failure")], [job(C, null)], [job(B)], [job(A)]])
    ).toBe(B);
    expect(find([[job(B)], [job(A)]], A)).toBe(A);
    expect(find([[job(B)]], A)).toBeNull();
  });

  it("別のジョブやステップの成功を数えない", () => {
    expect(find([[{ ...job(B), name: "dev deploy @ " + B }]])).toBeNull();
    expect(
      find([[{ ...job(B), steps: [{ name: "x", conclusion: "success" }] }]])
    ).toBeNull();
  });

  it("Beta の成功は、本番に出た記録 (タグと Release の根拠) にならない", () => {
    for (const path of ["deploy-beta.yml", "ci.yml"])
      expect(
        deploymentOf(
          {
            path: ".github/workflows/" + path,
            event: "push",
            head_branch: "main",
            head_sha: B,
          },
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

it("運営者が main で新しく起こした run だけを通す", () => {
  const env = {
    GITHUB_REPOSITORY: "shinyaoguri/p5stage",
    GITHUB_ACTOR: "shinyaoguri",
    GITHUB_TRIGGERING_ACTOR: "shinyaoguri",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ATTEMPT: "1",
  };
  checkRequest(env);
  for (const change of [
    { GITHUB_REPOSITORY: "fork/p5stage" },
    { GITHUB_ACTOR: "other" },
    { GITHUB_TRIGGERING_ACTOR: "other" },
    { GITHUB_REF: "refs/heads/feat/x" },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_RUN_ATTEMPT: "2" },
  ])
    expect(() => checkRequest({ ...env, ...change })).toThrow();
});

it("Dev の移行の承認を、Beta の承認として使えない", () => {
  const approval = (name: string) => [
    {
      state: "approved",
      user: { login: "shinyaoguri" },
      environments: [{ name }],
    },
  ];
  checkApproval(approval("beta"), "beta");
  expect(() => checkApproval(approval("dev-infra"), "beta")).toThrow("承認");
  expect(() =>
    checkApprovalPolicy(
      { can_admins_bypass: false, protection_rules: [] },
      "beta"
    )
  ).toThrow("beta の承認設定");
});

it("新しく当たる移行は、本番と Beta のうち進んでいる方と比べる", () => {
  const files: Record<string, string> = {
    [A]: "apps/web/migrations/2.sql\napps/web/migrations/3.sql\n",
    [B]: "apps/web/migrations/3.sql\n",
    [C]: "",
  };
  // 比べる元は、どれも対象の祖先。
  const git = ([command, , from]: string[]) =>
    command === "merge-base"
      ? { status: from === D ? 1 : 0, stdout: "" }
      : { status: 0, stdout: files[from!]! };
  expect(unappliedMigrations(D, [A, B], git)).toEqual([
    "apps/web/migrations/3.sql",
  ]);
  expect(unappliedMigrations(D, [A, null], git)).toHaveLength(2);
  expect(unappliedMigrations(D, [B, C], git)).toEqual([]);
  expect(unappliedMigrations(D, [null, null], git)).toBeNull();
});

it("巻き戻せる時点を読めなければ止める", () => {
  const bookmark =
    "00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683";
  expect(readBookmark(JSON.stringify({ bookmark }))).toBe(bookmark);
  for (const json of ["", "{}", '{"bookmark":""}', '{"bookmark":null}'])
    expect(() => readBookmark(json), json).toThrow();
});

describe("Beta に反映する", () => {
  const PREVIEW = "apps/preview/wrangler.beta.jsonc";
  const WEB = "apps/web/dist/server/wrangler.json";
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "p5stage-deploy-beta-"));
    for (const path of [PREVIEW, WEB]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(
        join(root, path),
        JSON.stringify({ name: path, routes: ["x"], workers_dev: false })
      );
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const run = (operation: "bootstrap" | "deploy", failAt = Infinity) => {
    const calls: { kind: string; routes?: unknown; rest: string[] }[] = [];
    const secret = operation === "bootstrap" ? "/tmp/beta.json" : undefined;
    let error: unknown;
    try {
      deployBeta(
        operation,
        B,
        secret,
        (args) => {
          if (args[0] === "d1")
            calls.push({
              kind: args.slice(0, 4).join(" "),
              rest: args.slice(6),
            });
          else {
            const config = JSON.parse(readFileSync(args[2]!, "utf8"));
            calls.push({
              kind: config.name,
              routes: config.routes,
              rest: args.slice(3),
            });
          }
          if (calls.length === failAt) throw Error("落ちた");
        },
        root
      );
    } catch (e) {
      error = e;
    }
    return { calls, error };
  };
  const migrate = { kind: "d1 migrations apply p5stage", rest: ["--remote"] };

  it("初回は移行 → preview → web をルートごと作り、secret は web にだけ渡す", () => {
    expect(run("bootstrap").calls).toEqual([
      migrate,
      { kind: PREVIEW, routes: ["x"], rest: ["--message", B] },
      {
        kind: WEB,
        routes: ["x"],
        rest: ["--message", B, "--secrets-file", "/tmp/beta.json"],
      },
    ]);
  });

  it("2 回目からは、ルートと secret に触れない", () => {
    expect(run("deploy").calls).toEqual([
      migrate,
      { kind: PREVIEW, routes: undefined, rest: ["--message", B] },
      { kind: WEB, routes: undefined, rest: ["--message", B] },
    ]);
  });

  it.each(["bootstrap", "deploy"] as const)(
    "%s は、落ちた段より後を出さない",
    (operation) => {
      for (const failAt of [1, 2]) {
        const { calls, error } = run(operation, failAt);
        expect(calls).toHaveLength(failAt);
        expect(error).toBeInstanceOf(Error);
      }
    }
  );

  it("初回に secret が無ければ、移行も始めない", () => {
    const calls: string[][] = [];
    for (const [operation, secret] of [
      ["bootstrap", undefined],
      ["deploy", "/tmp/beta.json"],
    ] as const)
      expect(() =>
        deployBeta(operation, B, secret, (args) => calls.push(args), root)
      ).toThrow("Client Secret");
    expect(calls).toEqual([]);
  });
});

describe("ワークフローの形", () => {
  const body = readFileSync(".github/workflows/deploy-beta.yml", "utf8");
  const wf = parse(body);

  it("人の起動だけで動き、反映は beta の承認の後に限る", () => {
    expect(Object.keys(wf.on)).toEqual(["workflow_dispatch"]);
    expect(wf.jobs.deploy.environment).toBe("beta");
    expect(wf.jobs.deploy.needs).toBe("plan");
    expect(wf.permissions).toEqual({ contents: "read", actions: "read" });
    expect(wf.concurrency["cancel-in-progress"]).toBe(false);
    expect(body).not.toMatch(/continue-on-error|always\(\)|: write/);
  });

  it("記録に使う名前がスクリプトと揃い、取り出すのは決めた SHA", () => {
    const sha = "${{ needs.plan.outputs.sha }}";
    expect(wf.jobs.deploy.name).toBe(deployJobName(sha));
    expect(wf.jobs.deploy.steps.at(-1).name).toBe(DEPLOY_STEP);
    expect(wf.jobs.deploy.steps[0].with.ref).toBe(sha);
    expect(wf.jobs.deploy.steps.at(-1).env.REQUESTED_SHA).toBe(sha);
  });

  it("資格情報は Beta のものだけを、反映のステップだけに渡す", () => {
    const steps = wf.jobs.deploy.steps;
    expect(JSON.stringify([wf.jobs.plan, steps.slice(0, -1)])).not.toContain(
      "secrets."
    );
    const used = body.match(/secrets\.\w+/g)!;
    expect(used).toHaveLength(3);
    for (const name of used) expect(name).toMatch(/^secrets\.BETA_/);
    // Client Secret は初回だけ。
    expect(steps.at(-1).env.BETA_GITHUB_CLIENT_SECRET).toContain(
      "operation == 'bootstrap' && "
    );
  });
});
