/**
 * 更新の札を押したときの再読み込みの前の手当て (#854 / #834)。保存の着地を待ってから下書きを
 * 書き切り、送っていない変更があるときだけ確かめ、取りやめたら離脱の確認を外さないことを見る。
 */

import { describe, expect, it } from "vitest";

import {
  prepareReload,
  reloadQuestion,
  type ReloadPrecautions,
} from "../src/lib/site/update-reload";

function harness(
  options: {
    unsent?: boolean;
    kept?: boolean;
    answer?: boolean;
  } = {}
) {
  const steps: string[] = [];
  let releaseSave: () => void = () => {};
  const saving = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  const precautions: ReloadPrecautions = {
    waitForSave: async () => {
      steps.push("wait");
      await saving;
      steps.push("saved");
    },
    flushDraft: () => {
      steps.push("flush");
      return Promise.resolve();
    },
    hasUnsentChanges: () => options.unsent ?? false,
    draftKept: () => options.kept ?? true,
    confirm: (question) => {
      steps.push(`confirm:${question.danger ? "danger" : "kept"}`);
      return Promise.resolve(options.answer ?? true);
    },
    allowLeave: () => {
      steps.push("allow");
    },
  };
  return { steps, precautions, releaseSave };
}

describe("prepareReload", () => {
  it("保存の着地を待ってから下書きを書き切る", async () => {
    const { steps, precautions, releaseSave } = harness();
    const result = prepareReload(precautions, "ja");
    await Promise.resolve();
    expect(steps).toEqual(["wait"]);
    releaseSave();
    expect(await result).toBe(true);
    expect(steps).toEqual(["wait", "saved", "flush", "allow"]);
  });

  it("送っていない変更が無ければ問わずに進める", async () => {
    const { steps, precautions, releaseSave } = harness({ unsent: false });
    releaseSave();
    expect(await prepareReload(precautions, "ja")).toBe(true);
    expect(steps.some((step) => step.startsWith("confirm"))).toBe(false);
  });

  it("送っていない変更があれば下書きを書き切った後に問う", async () => {
    const { steps, precautions, releaseSave } = harness({ unsent: true });
    releaseSave();
    expect(await prepareReload(precautions, "ja")).toBe(true);
    expect(steps).toEqual(["wait", "saved", "flush", "confirm:kept", "allow"]);
  });

  it("取りやめたら離脱の確認を外さずに false を返す", async () => {
    const { steps, precautions, releaseSave } = harness({
      unsent: true,
      answer: false,
    });
    releaseSave();
    expect(await prepareReload(precautions, "ja")).toBe(false);
    expect(steps).not.toContain("allow");
  });

  it("下書きに残せていなければ失われることを危険の問いで言う", async () => {
    const { steps, precautions, releaseSave } = harness({
      unsent: true,
      kept: false,
    });
    releaseSave();
    await prepareReload(precautions, "ja");
    expect(steps).toContain("confirm:danger");
  });
});

describe("reloadQuestion", () => {
  it("下書きに残っていれば戻せることを言い、危険にしない", () => {
    const question = reloadQuestion(true, "ja");
    expect(question.danger).toBe(false);
    expect(question.body.join("")).toContain("下書き");
    expect(question.cancelLabel).toBe("やめる");
  });

  it("下書きに残っていなければ危険の問いにする", () => {
    const question = reloadQuestion(false, "ja");
    expect(question.danger).toBe(true);
    expect(question.body.join("")).toContain("先に保存");
  });
});
