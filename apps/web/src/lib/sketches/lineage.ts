/**
 * 作品の系譜 (#1372 / ADR 0146)。元の作品から枝分かれした派生を、木にして返す。
 *
 * **見えない作品 (限定公開・未保存・凍結・削除・運営が外したもの) の所で木を切る。** 上へは、
 * 見えない親の手前までを辿ってそこを根にし、下へは、見えない派生の先を辿らない。間をつないで
 * 見せると、限定公開の作品が派生されていることを、URL を知らない人に漏らす (ADR 0011)。
 *
 * 派生元のまま・雛形のままの作品は一覧に載らないが、開けば誰でも見られる。その先に続きが
 * あるときだけ、つなぎとして木に残す。
 */

import { lineageTree, type LineageNode } from "../studios/lineage";
import { toSketchCards, type SketchCard } from "./card";
import { heldFromListing, openPublicSketch } from "./listed";
import type { SketchWithOwner } from "./sketch";
import {
  SKETCH_COLUMNS,
  toSketchWithOwner,
  type SketchWithOwnerRow,
} from "./store";

/** 辿る世代の数。根へも、葉へも、ここまで。 */
export const SKETCH_LINEAGE_DEPTH = 12;

/** 1 本の木に並べる派生の数。近い世代から、同じ世代なら新しいものから採る。 */
export const SKETCH_LINEAGE_LIMIT = 60;

/** 木の 1 枚。 */
export interface LineageWork {
  readonly card: SketchCard;
  /** 派生した時刻。元の作品は null。 */
  readonly derivedAt: number | null;
  /** 派生した人が書いた「何を変えたか」。空なら出さない。 */
  readonly note: string;
}

/** 木の節。描く側 (`LineageTree.astro`) が受け取る形。 */
export interface LineageBranch {
  readonly work: LineageWork;
  readonly children: readonly LineageBranch[];
}

export interface SketchLineage {
  readonly root: LineageBranch;
  /** 根が、見えない作品からの派生か。 */
  readonly fromHidden: boolean;
  /** 件数か世代の上限で、一部を省いたか。 */
  readonly truncated: boolean;
}

interface Item {
  readonly id: string;
  readonly parentId: string;
  readonly createdAt: number;
  readonly sketch: SketchWithOwner;
  /** 続きが無くても並べるか。 */
  readonly keep: boolean;
}

/*
 * 辿る側 (`up`・`down`) から作品の表を引かせるため、結合は CROSS JOIN で順を決める。統計の無い
 * SQLite は、作品の表を頭から読む計画を選ぶ。
 */

/** 見ている作品から、見える親を根まで辿る。先頭が見ている作品。 */
async function listAncestors(
  db: D1Database,
  sketchId: string
): Promise<SketchWithOwner[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE up(id, parent_id, step) AS (
         SELECT s.id, s.forked_from_sketch_id, 0 FROM sketches s WHERE s.id = ?
         UNION ALL
         SELECT s.id, s.forked_from_sketch_id, up.step + 1
           FROM up
          CROSS JOIN sketches s ON s.id = up.parent_id
          WHERE up.step < ? AND +${openPublicSketch("s")}
       )
       SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url
         FROM up
        CROSS JOIN sketches s ON s.id = up.id
         JOIN users u ON u.id = s.owner_id
        ORDER BY up.step`
    )
    .bind(sketchId, SKETCH_LINEAGE_DEPTH)
    .all<SketchWithOwnerRow>();
  return results.map(toSketchWithOwner);
}

type DescendantRow = SketchWithOwnerRow & {
  readonly lineage_listed: number;
  readonly lineage_depth: number;
};

/** 見える派生を、近い世代から辿る。1 件多く引いて、上限で切れたかを見る。 */
async function listDescendants(
  db: D1Database,
  sketchId: string
): Promise<DescendantRow[]> {
  const step = (parent: string) =>
    `s.forked_from_sketch_id = ${parent} AND +${openPublicSketch("s")}`;
  const { results } = await db
    .prepare(
      `WITH RECURSIVE down(id, depth, created_at) AS (
         SELECT s.id, 1, s.created_at FROM sketches s WHERE ${step("?")}
         UNION ALL
         SELECT s.id, down.depth + 1, s.created_at
           FROM down
          CROSS JOIN sketches s ON ${step("down.id")}
          WHERE down.depth <= ?
          ORDER BY 2, 3 DESC
          LIMIT ?
       )
       SELECT ${SKETCH_COLUMNS},
              u.login AS owner_login, u.avatar_url AS owner_avatar_url,
              down.depth AS lineage_depth,
              ${heldFromListing("s")} IS NULL AS lineage_listed
         FROM down
        CROSS JOIN sketches s ON s.id = down.id
         JOIN users u ON u.id = s.owner_id
        ORDER BY down.depth, down.created_at DESC`
    )
    .bind(sketchId, SKETCH_LINEAGE_DEPTH, SKETCH_LINEAGE_LIMIT + 1)
    .all<DescendantRow>();
  return results;
}

/** 並べない節 (続きの無い、派生元のままの作品) を、葉から順に落とす。 */
function prune(
  nodes: readonly LineageNode<Item>[]
): readonly LineageNode<Item>[] {
  return nodes
    .map(({ item, children }) => ({ item, children: prune(children) }))
    .filter(({ item, children }) => item.keep || children.length > 0);
}

/**
 * 作品の系譜を引く。元の作品も派生も無ければ null (系譜の欄を出さない)。
 *
 * 件数の多い木でも、見ている作品と、そこから根までの道は必ず入る。
 */
export async function loadSketchLineage(
  db: D1Database,
  sketchId: string,
  thumbnailOrigin: string | null,
  showLive: boolean
): Promise<SketchLineage | null> {
  const path = await listAncestors(db, sketchId);
  const root = path.at(-1);
  if (root === undefined) return null;

  const found = await Promise.all(
    [...new Set([root.id, sketchId])].map((id) => listDescendants(db, id))
  );
  const truncated =
    path.length > SKETCH_LINEAGE_DEPTH ||
    found.some(
      (rows) =>
        rows.length > SKETCH_LINEAGE_LIMIT ||
        rows.some((row) => row.lineage_depth > SKETCH_LINEAGE_DEPTH)
    );

  const items = new Map<string, Item>();
  const add = (sketch: SketchWithOwner, keep: boolean) => {
    if (sketch.id === root.id || sketch.forkedFromSketchId === null) return;
    items.set(sketch.id, {
      id: sketch.id,
      parentId: sketch.forkedFromSketchId,
      createdAt: sketch.createdAt,
      sketch,
      keep: keep || (items.get(sketch.id)?.keep ?? false),
    });
  };
  for (const sketch of path) add(sketch, true);
  for (const rows of found) {
    for (const row of rows.slice(0, SKETCH_LINEAGE_LIMIT)) {
      if (row.lineage_depth <= SKETCH_LINEAGE_DEPTH) {
        add(toSketchWithOwner(row), row.lineage_listed === 1);
      }
    }
  }

  const children = prune(
    lineageTree(root.id, [...items.values()], SKETCH_LINEAGE_DEPTH * 2)
  );
  if (children.length === 0) return null;

  const workOf = (
    sketch: SketchWithOwner,
    derivedAt: number | null
  ): LineageWork => ({
    card: toSketchCards([sketch], thumbnailOrigin, showLive)[0]!,
    derivedAt,
    note: derivedAt === null ? "" : sketch.remixNote,
  });
  const branch = (node: LineageNode<Item>): LineageBranch => ({
    work: workOf(node.item.sketch, node.item.createdAt),
    children: node.children.map(branch),
  });
  return {
    root: { work: workOf(root, null), children: children.map(branch) },
    fromHidden:
      root.forkedFromSketchId !== null && path.length <= SKETCH_LINEAGE_DEPTH,
    truncated,
  };
}
