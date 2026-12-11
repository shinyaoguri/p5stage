/**
 * いいねを受けるかの判断 (#201 / ADR 0033 の決定 1)。
 *
 * 約束は 3 つ — 自分の作品には押せないこと、凍結・未保存の作品には新しく付けられないこと、
 * **付けてあるものはいつでも外せること**。
 */

import { describe, expect, it } from "vitest";

import { planReaction } from "../src/lib/sketches/reaction";

const OWNER = 1;
const VIEWER = 2;
const sketch = {
  ownerId: OWNER,
  visibility: "public",
  currentRevision: "abc",
  publishedRevision: "abc",
  liveSince: null,
  gistDeletedAt: null,
} as const;

describe("planReaction", () => {
  it("他人の保存済みの作品には付けられる・外せる", () => {
    expect(planReaction(sketch, VIEWER, "add")).toEqual({ kind: "apply" });
    expect(planReaction(sketch, VIEWER, "remove")).toEqual({ kind: "apply" });
  });

  it("自分の作品には付けられない", () => {
    expect(planReaction(sketch, OWNER, "add")).toMatchObject({
      status: 422,
      code: "own_sketch",
    });
    expect(planReaction(sketch, OWNER, "remove")).toMatchObject({
      code: "own_sketch",
    });
  });

  it("無い作品 (tombstone を含む) は 404", () => {
    expect(planReaction(null, VIEWER, "add")).toMatchObject({ status: 404 });
    expect(planReaction(null, VIEWER, "remove")).toMatchObject({ status: 404 });
  });

  it("凍結した作品には付けられないが、外すことはできる", () => {
    const frozen = { ...sketch, gistDeletedAt: 10 };
    expect(planReaction(frozen, VIEWER, "add")).toMatchObject({
      status: 409,
      code: "frozen",
    });
    expect(planReaction(frozen, VIEWER, "remove")).toEqual({ kind: "apply" });
  });

  it("まだ保存されていない作品には付けられない", () => {
    const unsaved = {
      ...sketch,
      currentRevision: null,
      publishedRevision: null,
    };
    expect(planReaction(unsaved, VIEWER, "add")).toMatchObject({
      status: 409,
      code: "not_saved",
    });
  });

  it("最初の編集の回の途中 (顔がまだ無い) の作品には付けられないが、外すことはできる (#704)", () => {
    const unsealed = { ...sketch, publishedRevision: null };
    expect(planReaction(unsealed, VIEWER, "add")).toMatchObject({
      status: 409,
      code: "not_saved",
    });
    expect(planReaction(unsealed, VIEWER, "remove")).toEqual({ kind: "apply" });
  });

  it("顔が無くても、ライブ中なら付けられる (作者の最新を見せている)", () => {
    const live = { ...sketch, publishedRevision: null, liveSince: 5 };
    expect(planReaction(live, VIEWER, "add")).toEqual({ kind: "apply" });
  });
});
