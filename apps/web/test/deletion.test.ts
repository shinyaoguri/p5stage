/**
 * 作品の削除を受けるかの判断 (#165 / ADR 0026、#387 / ADR 0060)。
 *
 * 取り消せない操作なので、**持ち主にしか消させない**ことと、他人の作品の存在を
 * 漏らさないことがこの判断の約束。凍結しているかは問わない (ADR 0060)。
 */

import { describe, expect, it } from "vitest";

import { planSketchDeletion } from "../src/lib/sketches/deletion";

const OWNER = 1;
const live = { ownerId: OWNER, deletedAt: null };

describe("planSketchDeletion", () => {
  it("持ち主は作品を消せる (凍結しているかを問わない)", () => {
    expect(planSketchDeletion(live, OWNER)).toEqual({ kind: "delete" });
  });

  it("他人の作品と無い作品は同じ 404 (存在を漏らさない)", () => {
    expect(planSketchDeletion(live, 2)).toMatchObject({ status: 404 });
    expect(planSketchDeletion(null, OWNER)).toMatchObject({ status: 404 });
  });

  it("消えた作品をもう一度消すのは成功として返す (冪等)", () => {
    expect(planSketchDeletion({ ...live, deletedAt: 20 }, OWNER)).toEqual({
      kind: "already",
    });
  });

  it("他人の消えた作品は 404 のまま (tombstone の存在も漏らさない)", () => {
    expect(planSketchDeletion({ ...live, deletedAt: 20 }, 2)).toMatchObject({
      status: 404,
    });
  });
});
