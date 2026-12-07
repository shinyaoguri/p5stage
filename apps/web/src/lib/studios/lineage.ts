/**
 * 雛形からの派生の系譜 (#276 / ADR 0060)。
 *
 * D1 にも DOM にも触らない純ロジック。ストア (`loadCollectionLineage`) が再帰の CTE で
 * 引いた平らな行を、雛形を根にした木にする。
 */

/** 雛形から辿る深さ。子 (1) と孫 (2) まで。 */
export const LINEAGE_MAX_DEPTH = 2;

/** 並べる派生の数。 */
export const LINEAGE_LIMIT = 200;

/** 木に入れる行。派生元 (`parentId`) で親子をつなぐ。 */
export interface LineageItem {
  readonly id: string;
  readonly parentId: string;
  /** 派生した時刻 (作品を作った時刻)。兄弟はこの古い順。 */
  readonly createdAt: number;
}

export interface LineageNode<T extends LineageItem> {
  readonly item: T;
  readonly children: readonly LineageNode<T>[];
}

/**
 * 雛形 (`rootId`) を根にした木の、根の子の列を返す。
 *
 * - 兄弟は派生した古い順 (同じ時刻なら ID の順)
 * - 親が行に無いもの (上限で切れた・所属の外の作品の下) は捨てる
 * - `maxDepth` より深いものは並べない
 */
export function lineageTree<T extends LineageItem>(
  rootId: string,
  items: readonly T[],
  maxDepth: number = LINEAGE_MAX_DEPTH
): LineageNode<T>[] {
  const byParent = new Map<string, T[]>();
  for (const item of items) {
    const siblings = byParent.get(item.parentId) ?? [];
    siblings.push(item);
    byParent.set(item.parentId, siblings);
  }
  const build = (parentId: string, depth: number): LineageNode<T>[] => {
    if (depth > maxDepth) return [];
    return (byParent.get(parentId) ?? [])
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((item) => ({ item, children: build(item.id, depth + 1) }));
  };
  return build(rootId, 1);
}

/** 木の中の行の数 (根は数えない)。 */
export function countLineage<T extends LineageItem>(
  nodes: readonly LineageNode<T>[]
): number {
  return nodes.reduce((sum, node) => sum + 1 + countLineage(node.children), 0);
}
