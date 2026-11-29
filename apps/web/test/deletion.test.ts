/**
 * 作品の削除を受けるかの判断 (#165 / ADR 0026)。
 *
 * 取り消せない操作なので、**凍結していない作品を消させない**ことと、他人の作品の
 * 存在を漏らさないことがこの判断の約束。
 */

import { describe, expect, it } from "vitest";

import { planSketchDeletion } from "../src/lib/sketches/deletion";

const OWNER = 1;
const frozen = { ownerId: OWNER, gistDeletedAt: 10, deletedAt: null };

describe("planSketchDeletion", () => {
  it("持ち主は凍結した作品を消せる", () => {
    expect(planSketchDeletion(frozen, OWNER)).toEqual({ kind: "delete" });
  });

  it("凍結していない作品は消させない", () => {
    const plan = planSketchDeletion({ ...frozen, gistDeletedAt: null }, OWNER);
    expect(plan.kind === "reject" && plan.status).toBe(409);
    expect(plan.kind === "reject" && plan.code).toBe("not_frozen");
  });

  it("他人の作品と無い作品は同じ 404 (存在を漏らさない)", () => {
    expect(planSketchDeletion(frozen, 2)).toMatchObject({ status: 404 });
    expect(planSketchDeletion(null, OWNER)).toMatchObject({ status: 404 });
  });

  it("消えた作品をもう一度消すのは成功として返す (冪等)", () => {
    expect(planSketchDeletion({ ...frozen, deletedAt: 20 }, OWNER)).toEqual({
      kind: "already",
    });
  });

  it("他人の消えた作品は 404 のまま (墓石の存在も漏らさない)", () => {
    expect(planSketchDeletion({ ...frozen, deletedAt: 20 }, 2)).toMatchObject({
      status: 404,
    });
  });
});
