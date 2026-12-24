/**
 * 反映する SHA の選び方 (`deploy-plan.mjs`)。Dev・Beta・本番の反映が共有する (#832 / #1250)。
 * 見るのは、検査を通っていない SHA と、反映済みより古い SHA を出さないこと。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as plan from "../deploy-plan.mjs";

type Decision = { go: boolean; sha?: string; reason: string };
type Input = {
  requested?: string;
  deployed: () => string | null;
  history: (until: string | null) => string[] | null;
  passed: (sha: string) => boolean;
};
const { CI_GATE_JOB, CHECKS_STEP, checksPassed, decide, isFrozen } = plan as {
  CI_GATE_JOB: string;
  CHECKS_STEP: string;
  checksPassed: (jobs: unknown[]) => boolean;
  decide: (input: Input) => Decision;
  isFrozen: (raw?: string) => boolean;
};

/** main を古い順に 1〜5 とし、反映済みは 2。検査は 5 (先端) だけがまだ通っていない。 */
const sha = (n: number) => String(n).repeat(40);
const MAIN = [5, 4, 3, 2, 1].map(sha);

function run(over: Partial<Input> & { deployedSha?: string | null } = {}) {
  const { deployedSha = sha(2), ...rest } = over;
  return decide({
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

it("凍結は、はっきりした「いいえ」以外をすべて凍結とみなす", () => {
  for (const raw of [undefined, "", " ", "false", "0", "no", "OFF"])
    expect(isFrozen(raw), String(raw)).toBe(false);
  for (const raw of ["true", "1", "2027-01-20 の授業", "flase"])
    expect(isFrozen(raw), raw).toBe(true);
});

describe("decide", () => {
  it("検査を全部通った main の最新を選ぶ (CI 中・失敗の先端は飛ばす)", () => {
    expect(run()).toMatchObject({ go: true, sha: sha(4) });
    expect(run({ passed: (s) => s === sha(3) })).toMatchObject({
      sha: sha(3),
    });
    expect(run({ deployedSha: null })).toMatchObject({ sha: sha(4) });
  });

  it("新しい SHA が無い・検査を通ったものが無いときは何もしない", () => {
    expect(run({ deployedSha: sha(5) }).go).toBe(false);
    expect(run({ passed: () => false }).go).toBe(false);
    expect(run({ deployedSha: sha(4) }).go).toBe(false);
    expect(run({ deployedSha: "9".repeat(40) }).go).toBe(false);
  });

  it("指定した SHA だけを見て、先に進んだ先端へ移らない", () => {
    expect(run({ requested: sha(3) })).toMatchObject({ go: true, sha: sha(3) });
  });

  it("指定しても、検査を通っていない・反映済みより古い・main に無い SHA は通さない", () => {
    for (const requested of [sha(5), sha(1), "9".repeat(40)])
      expect(run({ requested }).go, requested).toBe(false);
  });

  it("反映済みと同じ SHA は、指定したときだけ出し直せる", () => {
    expect(run({ requested: sha(2) })).toMatchObject({ go: true, sha: sha(2) });
  });
});

describe("checksPassed", () => {
  const gate = (conclusion: string | null) => [
    { name: "lint / typecheck / test / build", steps: [] },
    { name: CI_GATE_JOB, steps: [{ name: CHECKS_STEP, conclusion }] },
  ];

  it("検査のステップの成功だけを、通ったとみなす", () => {
    expect(checksPassed(gate("success"))).toBe(true);
    expect(checksPassed(gate("failure"))).toBe(false);
    expect(checksPassed(gate(null))).toBe(false);
    expect(checksPassed([{ name: "scope" }])).toBe(false);
    expect(checksPassed([])).toBe(false);
  });

  it("ci-gate のステップの名前が揃っている", () => {
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
    const gateJob = ci.jobs[CI_GATE_JOB];
    expect(gateJob.name).toBe(CI_GATE_JOB);
    const step = gateJob.steps.find(
      (s: { name?: string }) => s.name === CHECKS_STEP
    );
    expect(step.run).toContain(".verify.result");
    expect(step.run).toContain(".e2e.result");
  });
});
