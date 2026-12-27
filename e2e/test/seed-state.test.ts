/**
 * E2E の状態をまとめて作る手順 (`e2e/seed-state.ts`) が、1 件ずつ当てていたときと同じものを
 * 置くこと (#1501)。
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { BUCKETS, freshSchemaSql, SEED_OBJECTS } from "../seed-state";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

describe("E2E の状態", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(freshSchemaSql());
  db.exec(read("../seed.sql"));

  it("すべてのマイグレーションを番号順に当て、当て済みとして記録する", () => {
    const files = readdirSync(
      new URL("../../apps/web/migrations/", import.meta.url)
    )
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const applied = db
      .prepare("SELECT name FROM d1_migrations ORDER BY id")
      .all()
      .map((row) => row["name"]);
    expect(applied).toEqual(files);
  });

  it("R2 に置く写しは、どれも種の作品か、わざと置く孤児のもの", () => {
    const gists = new Set(
      db
        .prepare("SELECT gist_id FROM sketches")
        .all()
        .map((row) => row["gist_id"])
    );
    // どの作品からも引けない Gist の写し (`orphan-gist-gc.spec.ts`)
    gists.add("e2e1000000000000000000000000000a");
    const ids = SEED_OBJECTS.filter(({ key }) => key.startsWith("gists/")).map(
      ({ key }) => key.split("/")[1]
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => !gists.has(id ?? ""))).toEqual([]);
  });

  it("置く物は実在し、バケットの名前は本体の設定と揃っている", () => {
    for (const { file } of SEED_OBJECTS) expect(existsSync(file)).toBe(true);
    const config = read("../../apps/web/wrangler.jsonc");
    for (const [binding, name] of Object.entries(BUCKETS)) {
      expect(config).toMatch(
        new RegExp(`"binding": "${binding}",\\s*"bucket_name": "${name}"`)
      );
    }
  });
});
