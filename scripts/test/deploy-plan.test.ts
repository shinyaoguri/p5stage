/**
 * `deploy-plan.mjs` の判定と、本番へ反映するワークフローの形 (#832 / ADR 0147)。
 *
 * 見るのは、**意図しない反映が起きない**こと — 時間外 (schedule の遅れを含む)・凍結中・対象なし・
 * 同じ SHA の重複・検査を通っていない SHA・反映済みより古い SHA。GitHub への問い合わせは偽物に
 * 差し替え、判定だけを見る。
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as plan from "../deploy-plan.mjs";

type Decision = { go: boolean; sha?: string; reason: string };
type Input = {
  trigger: string;
  mode?: string;
  freeze?: string;
  now: Date;
  requested?: string;
  deployed: () => string | null;
  history: (until: string | null) => string[] | null;
  passed: (sha: string) => boolean;
};

const {
  CI_GATE_JOB,
  CHECKS_STEP,
  MAX_WAIT_SECONDS,
  checksPassed,
  decide,
  decideCi,
  deployMode,
  inWindow,
  isFrozen,
  secondsUntilWindow,
} = plan as {
  CI_GATE_JOB: string;
  CHECKS_STEP: string;
  MAX_WAIT_SECONDS: number;
  checksPassed: (jobs: unknown[]) => boolean;
  decide: (input: Input) => Decision;
  decideCi: (vars: { mode?: string; freeze?: string }) => Decision;
  deployMode: (raw?: string) => { mode: string; known: boolean };
  inWindow: (now: Date) => boolean;
  isFrozen: (raw?: string) => boolean;
  secondsUntilWindow: (now: Date) => number | null;
};

const at = (time: string) => new Date(`2026-12-16T${time}Z`);
const IN_WINDOW = at("20:10:00");
const DAYTIME = at("03:00:00");

/** main を古い順に 1〜5 とし、反映済みは 2。検査は 5 (先端) だけがまだ通っていない。 */
const sha = (n: number) => String(n).repeat(40);
const MAIN = [5, 4, 3, 2, 1].map(sha);

function run(over: Partial<Input> & { deployedSha?: string | null } = {}) {
  const { deployedSha = sha(2), ...rest } = over;
  return decide({
    trigger: "scheduled",
    mode: "scheduled",
    freeze: "",
    now: IN_WINDOW,
    deployed: () => deployedSha,
    history: (until) => {
      if (until === null) return MAIN;
      const i = MAIN.indexOf(until);
      return i < 0 ? null : MAIN.slice(0, i + 1);
    },
    passed: (s) => s !== sha(5),
    ...rest,
  });
}

describe("リポジトリ変数の読み方", () => {
  it.each([
    [undefined, "immediate", true],
    ["", "immediate", true],
    [" Immediate ", "immediate", true],
    ["scheduled", "scheduled", true],
    // 知らない値は「マージのたび」に戻さない
    ["schedule", "scheduled", false],
    ["true", "scheduled", false],
  ])("DEPLOY_MODE=%j は %s (知っている値: %s)", (raw, mode, known) => {
    expect(deployMode(raw)).toEqual({ mode, known });
  });

  it.each([undefined, "", " ", "false", "FALSE", "0", "no", "off"])(
    "DEPLOY_FREEZE=%j は凍結しない",
    (raw) => {
      expect(isFrozen(raw)).toBe(false);
    }
  );

  it.each(["true", "1", "on", "2027-01-20 の授業", "flase"])(
    "DEPLOY_FREEZE=%j は凍結する (理由も書き誤りも凍結とみなす)",
    (raw) => {
      expect(isFrozen(raw)).toBe(true);
    }
  );
});

describe("反映枠 (毎日 5〜6 時・日本時間 = 20〜21 時・UTC)", () => {
  it.each([
    ["19:59:59", false],
    ["20:00:00", true],
    ["20:59:59", true],
    ["21:00:00", false],
    ["05:30:00", false], // 日本時間と UTC を取り違えていない
  ])("%s (UTC) は枠の中: %s", (time, expected) => {
    expect(inWindow(at(time))).toBe(expected);
  });

  it.each([
    ["20:30:00", 0],
    ["19:59:00", 60],
    ["15:00:00", MAX_WAIT_SECONDS],
    ["14:59:59", null],
    ["21:00:00", null],
  ])("%s (UTC) に着いた時計が待つ秒数は %s", (time, expected) => {
    expect(secondsUntilWindow(at(time))).toBe(expected);
  });
});

describe("decideCi (main への push の CI)", () => {
  it.each([
    [undefined, undefined, true],
    ["immediate", "", true],
    ["scheduled", "", false],
    ["typo", "", false],
    [undefined, "授業中", false],
    ["immediate", "true", false],
    ["scheduled", "true", false],
  ])("DEPLOY_MODE=%j・DEPLOY_FREEZE=%j なら反映: %s", (mode, freeze, go) => {
    expect(decideCi({ mode, freeze }).go).toBe(go);
  });
});

describe("decide (日次の反映枠)", () => {
  it("枠の中なら、検査を全部通った main の最新を反映する (CI 中・失敗の先端は飛ばす)", () => {
    expect(run()).toMatchObject({ go: true, sha: sha(4) });
    expect(run({ passed: (s) => s === sha(3) })).toMatchObject({
      go: true,
      sha: sha(3),
    });
    expect(run({ passed: () => true })).toMatchObject({
      go: true,
      sha: sha(5),
    });
  });

  it.each(["19:59:59", "21:00:00", "23:27:00"])(
    "枠の外 (%s UTC) に着いたら見送り、GitHub に問い合わせない",
    (time) => {
      const deployed = () => {
        throw new Error("問い合わせた");
      };
      expect(run({ now: at(time), deployed }).go).toBe(false);
    }
  );

  it("凍結中なら枠の中でも反映しない", () => {
    expect(run({ freeze: "2027-01-20 の授業" }).go).toBe(false);
  });

  it.each([undefined, "", "immediate"])(
    "DEPLOY_MODE=%j (マージのたび) なら枠では反映しない",
    (mode) => {
      expect(run({ mode }).go).toBe(false);
    }
  );

  it("知らない DEPLOY_MODE は枠で反映する (反映が永久に止まらない)", () => {
    expect(run({ mode: "schedule" })).toMatchObject({ go: true, sha: sha(4) });
  });

  it("反映済みが main の最新なら何もしない (対象なし・同じ SHA の重複)", () => {
    expect(run({ deployedSha: sha(5), passed: () => true }).go).toBe(false);
  });

  it("反映済みより新しく検査を通った SHA が無ければ何もしない (古い SHA へ戻さない)", () => {
    expect(run({ deployedSha: sha(4) }).go).toBe(false);
    expect(run({ passed: (s) => s === sha(1) || s === sha(2) }).go).toBe(false);
  });

  it("反映済みが分からない・main に無いときは何もしない", () => {
    expect(run({ deployedSha: null }).go).toBe(false);
    expect(run({ deployedSha: "9".repeat(40) }).go).toBe(false);
  });
});

describe("decide (反映の直前の確かめ直し)", () => {
  it("決めた SHA がまだ新しければ、その SHA を反映する (先に進んだ先端へ移らない)", () => {
    expect(run({ requested: sha(3), passed: () => true })).toMatchObject({
      go: true,
      sha: sha(3),
    });
  });

  it("待っている間に同じ SHA か新しい SHA が反映されていたら見送る", () => {
    expect(run({ requested: sha(4), deployedSha: sha(4) }).go).toBe(false);
    expect(run({ requested: sha(3), deployedSha: sha(4) }).go).toBe(false);
  });

  it("待っている間に凍結した・枠が閉じたら見送る", () => {
    expect(run({ requested: sha(4), freeze: "true" }).go).toBe(false);
    expect(run({ requested: sha(4), now: at("21:00:00") }).go).toBe(false);
  });
});

describe("decide (緊急反映)", () => {
  const emergency = (over: Parameters<typeof run>[0] = {}) =>
    run({ trigger: "emergency", now: DAYTIME, freeze: "授業中", ...over });

  it("枠の外でも凍結中でも、どの DEPLOY_MODE でも通す", () => {
    for (const mode of [undefined, "immediate", "scheduled"]) {
      expect(emergency({ mode })).toMatchObject({ go: true, sha: sha(4) });
      expect(emergency({ mode, requested: sha(3) })).toMatchObject({
        go: true,
        sha: sha(3),
      });
    }
  });

  it("検査を全部通っていない SHA は、指定しても通さない", () => {
    expect(emergency({ requested: sha(5) }).go).toBe(false);
    expect(emergency({ passed: () => false }).go).toBe(false);
  });

  it("反映済みより古い SHA・main に無い SHA は通さない", () => {
    expect(emergency({ requested: sha(1) }).go).toBe(false);
    expect(emergency({ requested: "9".repeat(40) }).go).toBe(false);
  });

  it("反映済みと同じ SHA は、指定したときだけ出し直せる", () => {
    expect(emergency({ requested: sha(2) })).toMatchObject({
      go: true,
      sha: sha(2),
    });
    expect(emergency({ deployedSha: sha(4) }).go).toBe(false);
  });

  it("反映の記録が無くても、検査を通った SHA なら出せる", () => {
    expect(emergency({ deployedSha: null })).toMatchObject({
      go: true,
      sha: sha(4),
    });
  });
});

it("知らない契機は誤りとして止まる", () => {
  expect(() => run({ trigger: "cron" })).toThrow();
});

describe("checksPassed", () => {
  const gate = (conclusion: string | null, reflected = "success") => [
    { name: "lint / typecheck / test / build", steps: [] },
    {
      name: CI_GATE_JOB,
      steps: [
        { name: CHECKS_STEP, conclusion },
        { name: "本番反映", conclusion: reflected },
      ],
    },
  ];

  it("検査のステップが通っていれば、反映だけ失敗した SHA も通ったとみなす", () => {
    expect(checksPassed(gate("success"))).toBe(true);
    expect(checksPassed(gate("success", "failure"))).toBe(true);
  });

  it("検査の失敗・途中・取り消し (ci-gate が無い) は通っていない", () => {
    expect(checksPassed(gate("failure"))).toBe(false);
    expect(checksPassed(gate(null))).toBe(false);
    expect(checksPassed([{ name: "scope" }])).toBe(false);
    expect(checksPassed([])).toBe(false);
  });
});

describe("コマンドとしての振る舞い", () => {
  const SCRIPT = fileURLToPath(new URL("../deploy-plan.mjs", import.meta.url));
  const cli = (command: string, env: Record<string, string>) => {
    const r = spawnSync(process.execPath, [SCRIPT, command], {
      encoding: "utf8",
      // gh に届く前に止まることも見るので、PATH を空にして呼べなくしておく
      env: { PATH: "", GITHUB_REPOSITORY: "owner/repo", ...env },
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };

  it("ci は決めた結果を deploy に書く", () => {
    expect(cli("ci", {}).out).toContain("deploy=true\n");
    expect(cli("ci", { DEPLOY_FREEZE: "on" }).out).toContain("deploy=false\n");
    expect(cli("ci", { DEPLOY_MODE: "sched" }).out).toContain("::warning::");
  });

  it("confirm は、CI からの反映でも凍結を見る", () => {
    const env = { TRIGGER: "ci", SHA: sha(1) };
    expect(cli("confirm", env).out).toContain("go=true\n");
    expect(cli("confirm", { ...env, DEPLOY_FREEZE: "on" }).out).toContain(
      "go=false\n"
    );
  });

  it.each(["abc", "$(id)", `${"a".repeat(40)}\ngo=true`, "main"])(
    "SHA の形でない指定 (%j) は、何も出さずに落ちる",
    (value) => {
      const r = cli("plan", { TRIGGER: "emergency", SHA: value });
      expect(r.status).toBe(1);
      expect(r.out).not.toContain("go=");
      expect(r.err).toContain("40 桁");
    }
  );

  it("問い合わせに失敗したら、反映せずに落ちる", () => {
    const r = cli("plan", { TRIGGER: "emergency" });
    expect(r.status).toBe(1);
    expect(r.out).not.toContain("go=");
  });
});

describe("ワークフローの形", () => {
  const read = (name: string) =>
    readFileSync(
      fileURLToPath(
        new URL(`../../.github/workflows/${name}`, import.meta.url)
      ),
      "utf8"
    );
  const ci = parse(read("ci.yml"));
  const deploy = parse(read("deploy.yml"));
  const scheduled = parse(read("scheduled-deploy.yml"));
  const clock = parse(read("deploy-clock.yml"));
  type Step = {
    id?: string;
    name?: string;
    if?: string;
    run?: string;
    uses?: string;
    env?: Record<string, string>;
    with?: Record<string, string>;
  };
  const steps: Step[] = deploy.jobs.deploy.steps;
  const VARS = {
    DEPLOY_MODE: "${{ vars.DEPLOY_MODE }}",
    DEPLOY_FREEZE: "${{ vars.DEPLOY_FREEZE }}",
  };

  it("反映の順は preview → stats → D1 と web で、凍結の確かめ直しがそのすべての前にある", () => {
    const names = steps.map((s) => s.name);
    const order = [
      "反映してよいか確かめ直す",
      "preview (別オリジン実行環境) をデプロイ",
      "stats (研究用統計の受け口) をデプロイ",
      "web (本体) をデプロイ",
    ].map((name) => names.indexOf(name));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    const confirm = steps[order[0] ?? -1];
    expect(confirm).toMatchObject({
      id: "confirm",
      env: { ...VARS, SHA: "${{ inputs.sha }}" },
      run: "node scripts/deploy-plan.mjs confirm",
    });
    // 確かめ直した後のステップは、どれも結果を見る (1 つでも漏れると凍結中にそこだけ出る)
    for (const step of steps.slice((order[0] ?? 0) + 1)) {
      expect(step.if, step.name ?? step.run ?? step.uses).toBe(
        "steps.confirm.outputs.go == 'true'"
      );
    }
  });

  it("checkout も、ビルドと Worker に残す版も、反映する SHA を使う (github.sha ではない)", () => {
    const checkout = steps.find((s) => s.uses?.startsWith("actions/checkout"));
    expect(checkout?.with?.ref).toBe("${{ inputs.sha }}");
    expect(deploy.jobs.deploy.env.DEPLOY_SHA).toBe("${{ inputs.sha }}");
    expect(steps.map((s) => s.run)).toContain(
      'GITHUB_SHA="$DEPLOY_SHA" npm run build'
    );
    for (const step of steps) {
      expect(step.run ?? "").not.toMatch(/\$\{?GITHUB_SHA/);
    }
    expect(JSON.stringify(deploy)).not.toContain("github.sha");
  });

  it("反映はどの契機でも同時に 1 つで、進行中のものを取り消さない", () => {
    expect(deploy.jobs.deploy.concurrency).toEqual({
      group: "deploy-production",
      "cancel-in-progress": false,
    });
    // main の CI も、進行中の反映ごと取り消されない
    expect(ci.concurrency["cancel-in-progress"]).toBe(
      "${{ github.event_name == 'pull_request' }}"
    );
  });

  it("CI は、verify と e2e を通った push を、決めた結果に従って反映する", () => {
    const verify: Step[] = ci.jobs.verify.steps;
    expect(ci.jobs.verify.outputs.deploy).toBe(
      "${{ steps.deploy_plan.outputs.deploy }}"
    );
    expect(verify.find((s) => s.id === "deploy_plan")).toMatchObject({
      if: "github.event_name == 'push' && github.ref == 'refs/heads/main'",
      env: VARS,
      run: "node scripts/deploy-plan.mjs ci",
    });
    expect(ci.jobs.deploy).toMatchObject({
      needs: ["verify", "e2e"],
      if: "github.event_name == 'push' && github.ref == 'refs/heads/main' && needs.verify.outputs.deploy == 'true'",
      uses: "./.github/workflows/deploy.yml",
      with: { sha: "${{ github.sha }}", trigger: "ci" },
    });
  });

  it("ci-gate の検査のステップの名前が checksPassed と揃い、反映の結果を見ていない", () => {
    expect(ci.jobs[CI_GATE_JOB].name).toBe(CI_GATE_JOB);
    const step = ci.jobs[CI_GATE_JOB].steps.find(
      (s: Step) => s.name === CHECKS_STEP
    );
    expect(step.run).toContain(".verify.result");
    expect(step.run).toContain(".e2e.result");
    expect(step.run).not.toContain(".deploy");
  });

  it("日次の反映枠と緊急反映は、決めた SHA を同じ手順で反映する", () => {
    expect(scheduled.jobs.deploy).toMatchObject({
      needs: "plan",
      if: "needs.plan.outputs.go == 'true'",
      uses: "./.github/workflows/deploy.yml",
      with: {
        sha: "${{ needs.plan.outputs.sha }}",
        trigger: "${{ needs.plan.outputs.trigger }}",
      },
    });
    expect(scheduled.jobs.plan.if).toContain("github.ref == 'refs/heads/main'");
    const step = scheduled.jobs.plan.steps.find((s: Step) => s.id === "plan");
    expect(step.env).toMatchObject({ ...VARS, SHA: "${{ inputs.sha }}" });
    expect(step.run).toContain("node scripts/deploy-plan.mjs plan");
  });

  it("手で起こす入口は理由を必須にし、入力をシェルへ直接展開しない", () => {
    expect(scheduled.on.workflow_dispatch.inputs.reason.required).toBe(true);
    for (const workflow of [deploy, scheduled, clock]) {
      for (const job of Object.values<{ steps?: Step[] }>(workflow.jobs)) {
        for (const step of job.steps ?? []) {
          expect(step.run ?? "").not.toContain("${{");
        }
      }
    }
  });

  it("時計が終わると反映の判定が起き、時計そのものは本番に触らない", () => {
    expect(scheduled.on.workflow_run).toMatchObject({
      workflows: [clock.name],
      types: ["completed"],
      branches: ["main"],
    });
    expect(scheduled.on.schedule).toBeUndefined();
    expect(read("deploy-clock.yml")).not.toContain("secrets.");
    // 待つ長さの上限が、ジョブの上限に収まっている
    expect(clock.jobs.wait["timeout-minutes"] * 60).toBeGreaterThan(
      MAX_WAIT_SECONDS
    );
  });

  it("反映に関わるワークフローは書き込みの権限を持たない", () => {
    for (const name of [
      "deploy.yml",
      "scheduled-deploy.yml",
      "deploy-clock.yml",
    ]) {
      expect(read(name)).not.toMatch(/: write\b/);
      expect(read(name)).not.toContain("secrets: inherit");
    }
  });
});
