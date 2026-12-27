/** ステージのページに出す募集 (#1111 / ADR 1111)。見える範囲と並びを、D1 の移行で確かめる。 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listStageCalls } from "../src/lib/studios/stage-calls";
import { asD1, migratedSqlite } from "./helpers/sqlite-d1";

const OWNER = 1;
const OTHER = 2;
const CASTLE = "11111111-1111-4111-8111-111111111111";
const NOW = 1000;

let sql: ReturnType<typeof migratedSqlite>;
beforeEach(() => {
  sql = migratedSqlite();
  sql.exec(
    `INSERT INTO users (id,login,created_at,updated_at) VALUES
       (${OWNER},'castle',1,1),(${OTHER},'other',1,1);
     INSERT INTO stages (id, owner_id, name, visibility, scene, created_at, updated_at)
       VALUES ('${CASTLE}', ${OWNER}, '城', 'public', '{}', 0, 0);`
  );
  studio("own", OWNER);
});
afterEach(() => sql.close());

function studio(id: string, host: number): void {
  sql.exec(
    `INSERT INTO studios (id,title,visibility,join_policy,invite_token,owner_id,created_at,updated_at)
       VALUES ('${id}','${id}','public','open','${id}',${host},1,1);
     INSERT INTO studio_members (studio_id,user_id,role,joined_at)
       VALUES ('${id}',${host},'host',1);`
  );
}

function call(
  id: string,
  {
    studioId = "own",
    opensAt = null as number | null,
    deadlineAt = null as number | null,
    draft = 0,
    stage = CASTLE,
  } = {}
): void {
  sql
    .prepare(
      `INSERT INTO studio_collections (id, studio_id, title, position, draft,
         opens_at, deadline_at, stage_id, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, 1, 1)`
    )
    .run(id, studioId, id, draft, opensAt, deadlineAt, stage);
}
const listed = async () =>
  (await listStageCalls(asD1(sql), CASTLE, NOW)).map(({ title }) => title);

describe("ステージの募集", () => {
  it("受付中を締切の近い順に先へ、受付前を後ろに並べ、終わったものは出さない", async () => {
    call("いつでも");
    call("来月", { opensAt: 2000, deadlineAt: 3000 });
    call("遠い", { deadlineAt: 9000 });
    call("今日まで", { opensAt: 1, deadlineAt: NOW });
    call("終わった", { deadlineAt: NOW - 1 });
    call("準備中", { draft: 1 });
    call("別のステージ", { stage: "22222222-2222-4222-8222-222222222222" });
    expect(await listed()).toEqual(["今日まで", "遠い", "いつでも", "来月"]);
    const [first, , , last] = await listStageCalls(asD1(sql), CASTLE, NOW);
    expect(first).toMatchObject({
      studioId: "own",
      hostLogin: "castle",
      openJoin: true,
      open: true,
    });
    expect(last?.open).toBe(false);
  });

  it("持ち主が主催していないスタジオの回は出さない。共同主催になれば出す", async () => {
    studio("others", OTHER);
    call("勝手に", { studioId: "others" });
    expect(await listed()).toEqual([]);
    sql.exec(
      `INSERT INTO studio_members (studio_id,user_id,role,joined_at)
         VALUES ('others',${OWNER},'member',1)`
    );
    expect(await listed()).toEqual([]);
    sql.exec(`UPDATE studio_members SET role='host'`);
    expect(await listed()).toEqual(["勝手に"]);
  });

  it.each([
    "visibility='unlisted'",
    "visibility='members', join_policy='invite'",
    "archived_at=1",
    "deleted_at=1",
    "moderation_hold='pending'",
    "moderation_hold='hidden'",
  ])("スタジオが %s になったら出さない", async (change) => {
    call("回");
    expect(await listed()).toEqual(["回"]);
    sql.exec(`UPDATE studios SET ${change}`);
    expect(await listed()).toEqual([]);
  });
});
