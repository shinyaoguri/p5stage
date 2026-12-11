/**
 * E2E の種 (`e2e/seed.sql`) が、実行の途中で配信の再検証に入らないこと (#360)。
 *
 * 偽 GitHub は種の Gist の多くを持たない。再検証の間隔 (`REVALIDATE_AFTER_MS`) を
 * 過ぎた種の作品ページを開くと、裏の確かめ直しが 404 を 2 回受けて**作品を凍結する**。
 * 凍結した作品は一覧から外れるので、全件実行がその間隔を超えたところで、種を前提に
 * したテスト (ユーザーページの一覧・タグなど) が別の spec の閲覧に巻き込まれて落ちた。
 * 実行時間は spec が増えるほど延びるので、「投入した時刻なら間に合う」に頼らない。
 *
 * 判定は本物の `planDelivery` に任せ、種を当てた D1 と同じ形の SQLite で確かめる。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { planDelivery } from "../../apps/web/src/lib/sketches/delivery-plan";
import type { Sketch } from "../../apps/web/src/lib/sketches/sketch";

const MIGRATIONS = new URL("../../apps/web/migrations/", import.meta.url);
const SEED = new URL("../seed.sql", import.meta.url);

/** 種を入れてから、テストの実行がどれだけ続いても再検証に入らないと言える長さ。 */
const RUN_ALLOWANCE_MS = 24 * 60 * 60 * 1000;

/**
 * わざと再検証を踏ませる種。作者が GitHub 側で壊した作品 (#70) で、作品ページを
 * 開けば裏で確かめ直しが走ることを見る。偽 GitHub 側にも同じ Gist がある。
 */
const STALE_ON_PURPOSE = ["E2EBlockedAst001"];

interface SeedRow {
  readonly id: string;
  readonly gist_id: string | null;
  readonly current_revision: string | null;
  readonly published_revision: string | null;
  readonly listing_hold: string | null;
  readonly published_listing_hold: string | null;
  readonly revision_checked_at: number | null;
  readonly gist_deleted_at: number | null;
}

function seededSketches(): SeedRow[] {
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  db.exec(readFileSync(SEED, "utf8"));
  return db
    .prepare(
      `SELECT id, gist_id, current_revision, published_revision,
              listing_hold, published_listing_hold,
              revision_checked_at, gist_deleted_at
         FROM sketches ORDER BY id`
    )
    .all() as unknown as SeedRow[];
}

/** `planDelivery` が読む列だけを写す (残りは判定に使われない)。 */
function toSketch(row: SeedRow): Sketch {
  return {
    id: row.id,
    gistId: row.gist_id,
    currentRevision: row.current_revision,
    publishedRevision: row.published_revision,
    revisionCheckedAt: row.revision_checked_at,
    gistDeletedAt: row.gist_deleted_at,
  } as Sketch;
}

describe("E2E の種", () => {
  const rows = seededSketches();
  const later = Date.now() + RUN_ALLOWANCE_MS;

  /** 配信の道に乗る (コピーを配り、再検証の対象になりうる) 種。 */
  const served = rows.filter(
    (row) => planDelivery(toSketch(row), Date.now()).kind === "serve"
  );

  it("保存済みの種はすべて区切り済み (作品の顔が作者の最新と同じ — #679)", () => {
    // 区切っていない種があると、作者以外には未保存に見えて一覧からも外れる。
    const unsealed = rows.filter(
      (row) =>
        row.current_revision !== null &&
        row.published_revision !== row.current_revision
    );
    expect(unsealed.map((row) => row.id)).toEqual([]);
  });

  it("種の顔の「一覧に載せない理由」は、作者の最新のものと同じ (#704)", () => {
    expect(
      rows
        .filter((row) => row.published_listing_hold !== row.listing_hold)
        .map((row) => row.id)
    ).toEqual([]);
  });

  it("配信の道に乗る種がある (空の集合で通っていない)", () => {
    expect(served.map((row) => row.id)).toContain("E2EPublicSketch0");
  });

  it("投入から 1 日たっても、再検証に入る種はわざと古くしたものだけ", () => {
    const revalidated = served
      .filter((row) => {
        const plan = planDelivery(toSketch(row), later);
        return plan.kind === "serve" && plan.revalidate;
      })
      .map((row) => row.id);

    expect(revalidated).toEqual(STALE_ON_PURPOSE);
  });
});
