/**
 * トップの「スタジオ」の棚の絞り込み (#455 / ADR 0116 の決定 3)。
 *
 * 一覧の並びの先頭から、作品の少ない (`MIN_SHELF_CARDS` 未満) スタジオを除いて
 * `STUDIO_SHELF_SIZE` 件。出すものが無ければ null (トップは見出しと案内だけを出す — ADR 0155)。
 */

import { describe, expect, it, vi } from "vitest";

import {
  pickStudioShelf,
  STUDIO_SHELF_SIZE,
} from "../src/lib/home/studio-shelf";
import { MIN_SHELF_CARDS } from "../src/lib/home/tag-shelves";
import type { ListedStudio } from "../src/lib/studios/listing";

vi.mock("cloudflare:workers", () => ({ env: {} }));

function studio(id: string, works: number): ListedStudio {
  return {
    id,
    title: id,
    ownerLogin: "host",
    createdAt: 0,
    openRound: null,
    works,
  };
}

describe("pickStudioShelf", () => {
  it("作品が棚の下限に届かないスタジオは出さない (ちょうど下限なら出す)", () => {
    expect(
      pickStudioShelf([
        studio("few", MIN_SHELF_CARDS - 1),
        studio("enough", MIN_SHELF_CARDS),
      ])?.map((entry) => entry.id)
    ).toEqual(["enough"]);
  });

  it("並びを保ったまま先頭の数件だけを出す", () => {
    const studios = Array.from({ length: STUDIO_SHELF_SIZE + 2 }, (_, index) =>
      studio(`s-${index}`, MIN_SHELF_CARDS + index)
    );

    expect(pickStudioShelf(studios)?.map((entry) => entry.id)).toEqual(
      studios.slice(0, STUDIO_SHELF_SIZE).map((entry) => entry.id)
    );
  });

  it("出すスタジオが無ければ null", () => {
    expect(pickStudioShelf([])).toBeNull();
    expect(pickStudioShelf([studio("few", 0)])).toBeNull();
  });
});
