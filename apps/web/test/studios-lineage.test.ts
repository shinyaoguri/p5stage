/**
 * 雛形からの派生の系譜 (#276 / ADR 0060)。
 */

import { describe, expect, it } from "vitest";

import {
  countLineage,
  LINEAGE_LIMIT,
  LINEAGE_MAX_DEPTH,
  lineageTree,
  type LineageNode,
} from "../src/lib/studios/lineage";

const item = (id: string, parentId: string, createdAt: number) => ({
  id,
  parentId,
  createdAt,
});

type Item = ReturnType<typeof item>;

/** 木を `id(子, 子)` の文字に崩して比べやすくする。 */
function shape(nodes: readonly LineageNode<Item>[]): string {
  return nodes
    .map((node) =>
      node.children.length === 0
        ? node.item.id
        : `${node.item.id}(${shape(node.children)})`
    )
    .join(", ");
}

describe("lineageTree", () => {
  it("雛形を根にして、子と孫を入れ子にする", () => {
    const tree = lineageTree("root", [
      item("b", "root", 20),
      item("a", "root", 10),
      item("a1", "a", 30),
      item("b1", "b", 40),
      item("a2", "a", 25),
    ]);
    expect(shape(tree)).toBe("a(a2, a1), b(b1)");
    expect(countLineage(tree)).toBe(5);
  });

  it("同じ時刻の兄弟は ID の順", () => {
    expect(
      shape(lineageTree("root", [item("y", "root", 1), item("x", "root", 1)]))
    ).toBe("x, y");
  });

  it("親が行に無いものは捨てる", () => {
    const tree = lineageTree("root", [
      item("a", "root", 1),
      item("orphan", "missing", 2),
    ]);
    expect(shape(tree)).toBe("a");
  });

  it("既定では孫まで (ひ孫は並べない)", () => {
    expect(LINEAGE_MAX_DEPTH).toBe(2);
    expect(LINEAGE_LIMIT).toBe(200);
    const tree = lineageTree("root", [
      item("a", "root", 1),
      item("a1", "a", 2),
      item("a11", "a1", 3),
    ]);
    expect(shape(tree)).toBe("a(a1)");
  });

  it("派生が無ければ空", () => {
    expect(lineageTree("root", [])).toEqual([]);
  });
});
