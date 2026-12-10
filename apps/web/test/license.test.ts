/**
 * 作品のライセンス (#289 / ADR 0044 の決定 2〜5)。
 *
 * ここが緩むと、**作者が許していない外向きの許しを p5stage が勝手に出す**ことになる。
 * 継承 (SA) の親から別のライセンスの子が作れる、未指定の親の作品に子の側で
 * ライセンスが付く、といった誤りは画面でもサーバでも同じ判断から生まれるので、
 * 純関数の段階で表ごと押さえる。
 *
 * D1 の列 (CHECK・既存行が NULL のまま・`updated_at` を動かさない) は、実際の
 * マイグレーションを当てた SQLite で確かめる (`live-reactions.test.ts` と同じ作法)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  allowedChildLicenses,
  DEFAULT_LICENSE,
  isLicense,
  licenseAssetNames,
  licenseFileContent,
  licenseLabel,
  licenseOptionGroups,
  licenseOptionLabel,
  licenseOptions,
  LICENSES,
  licenseUrl,
  type License,
} from "../src/lib/sketches/license";
import {
  licenseFileParent,
  licenseSketchUrl,
  sketchUrl,
} from "../src/lib/sketches/license-sync";
import {
  getLicenseBoundary,
  getLicenseParent,
  LICENSE_LINEAGE_MAX_DEPTH,
  setSketchLicense,
} from "../src/lib/sketches/store";

describe("識別子", () => {
  it("5 つの SPDX 識別子だけを通す", () => {
    for (const license of LICENSES) expect(isLicense(license)).toBe(true);
    expect(LICENSES).toHaveLength(5);
    // 改変禁止 (ND) と All rights reserved は選択肢に無い (決定 2)。
    expect(isLicense("CC-BY-ND-4.0")).toBe(false);
    expect(isLicense("cc-by-sa-4.0")).toBe(false);
    expect(isLicense("")).toBe(false);
    expect(isLicense(null)).toBe(false);
  });

  it("既定は CC BY-SA 4.0", () => {
    expect(DEFAULT_LICENSE).toBe("CC-BY-SA-4.0");
  });

  it("どれも表示名と https の URL を持つ", () => {
    for (const license of LICENSES) {
      expect(licenseLabel(license)).not.toBe("");
      expect(licenseUrl(license)).toMatch(/^https:\/\//);
    }
    expect(licenseLabel("CC-BY-SA-4.0")).toBe("表示 — 継承");
  });
});

describe("選ぶ画面の名前と並び (#395)", () => {
  it("名前は平易な文で外で何をしてよいかを言い、括弧に略称を添える", () => {
    expect(licenseOptionLabel("CC-BY-SA-4.0")).toBe(
      "クレジットを残せば自由に使える。改変したら同じ条件で (CC BY-SA 4.0)"
    );
    expect(licenseOptionLabel("CC-BY-4.0")).toBe(
      "クレジットを残せば自由に使える (CC BY 4.0)"
    );
    expect(licenseOptionLabel("CC0-1.0")).toBe(
      "条件なしで誰でも自由に使える (CC0 1.0)"
    );
    expect(licenseOptionLabel("CC-BY-NC-SA-4.0")).toContain("営利目的以外");
    expect(licenseOptionLabel("MIT")).toMatch(/\(MIT\)$/);
    // 同じ名前の選択肢が並ばない。
    expect(new Set(LICENSES.map(licenseOptionLabel)).size).toBe(
      LICENSES.length
    );
  });

  it("BY-SA・BY・CC0 を前に出し、NC-SA と MIT をその他にまとめる", () => {
    expect(licenseOptionGroups(LICENSES)).toEqual({
      primary: ["CC-BY-SA-4.0", "CC-BY-4.0", "CC0-1.0"],
      other: ["CC-BY-NC-SA-4.0", "MIT"],
    });
  });

  it("縛りで狭まった範囲は、渡されたものだけを同じ並びで分ける", () => {
    expect(licenseOptionGroups(["CC-BY-NC-SA-4.0"])).toEqual({
      primary: [],
      other: ["CC-BY-NC-SA-4.0"],
    });
    expect(licenseOptionGroups(["MIT", "CC0-1.0"])).toEqual({
      primary: ["CC0-1.0"],
      other: ["MIT"],
    });
    expect(licenseOptionGroups([])).toEqual({ primary: [], other: [] });
  });
});

describe("licenseAssetNames (LICENSE と断りに使うアセットの名前)", () => {
  const entry = {
    sha256: "a".repeat(64),
    size: 1,
    mime: "image/png",
  };

  it("assets.json の名前を名前順に返す", () => {
    expect(
      licenseAssetNames({
        "sketch.js": "",
        "assets.json": JSON.stringify({
          version: 1,
          assets: { "zebra.png": entry, "cat.png": entry },
        }),
      })
    ).toEqual(["cat.png", "zebra.png"]);
  });

  it("assets.json が無い・読めないなら空", () => {
    expect(licenseAssetNames({ "sketch.js": "" })).toEqual([]);
    expect(licenseAssetNames({ "assets.json": "{" })).toEqual([]);
    expect(
      licenseAssetNames({
        "assets.json": JSON.stringify({ version: 1, assets: {} }),
      })
    ).toEqual([]);
  });
});

describe("allowedChildLicenses (決定 4 の表)", () => {
  const cases: [License | null, readonly (License | null)[]][] = [
    ["CC-BY-SA-4.0", ["CC-BY-SA-4.0"]],
    ["CC-BY-NC-SA-4.0", ["CC-BY-NC-SA-4.0"]],
    ["CC-BY-4.0", LICENSES],
    ["MIT", LICENSES],
    ["CC0-1.0", LICENSES],
    [null, [null]],
  ];

  it.each(cases)("親が %s なら子は %j", (parent, expected) => {
    expect(allowedChildLicenses(parent)).toEqual(expected);
  });

  it("継承の付かない親からは未指定を選ばせない", () => {
    expect(allowedChildLicenses("CC-BY-4.0")).not.toContain(null);
  });
});

describe("licenseOptions (縛りの境界から求める選択肢)", () => {
  it("境界が無い (派生でない・自分の作品だけの系譜) なら 5 つのどれでも", () => {
    expect(licenseOptions(null)).toEqual({ options: LICENSES, basis: null });
  });

  it("境界の親が SA なら SA に固定される", () => {
    expect(
      licenseOptions({
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: "CC-BY-SA-4.0",
      })
    ).toEqual({ options: ["CC-BY-SA-4.0"], basis: "CC-BY-SA-4.0" });
  });

  it("親が後からライセンスを変えても、派生した時点の値で縛る", () => {
    // 子が受け取った許しは取り消せない。逆に、親が SA へ締めても子は縛り直さない。
    expect(
      licenseOptions({
        forkedFromLicense: "CC-BY-4.0",
        parentLicenseNow: "CC-BY-SA-4.0",
      }).options
    ).toEqual(LICENSES);
    expect(
      licenseOptions({
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: "MIT",
      }).options
    ).toEqual(["CC-BY-SA-4.0"]);
  });

  it("未指定の親のままなら変えられない", () => {
    expect(
      licenseOptions({ forkedFromLicense: null, parentLicenseNow: null })
    ).toEqual({ options: [], basis: null });
  });

  it("未指定だった親の作者が後で選んだら、親の今の値で縛り直す", () => {
    expect(
      licenseOptions({
        forkedFromLicense: null,
        parentLicenseNow: "CC-BY-SA-4.0",
      })
    ).toEqual({ options: ["CC-BY-SA-4.0"], basis: "CC-BY-SA-4.0" });
    // 縛りの根拠も親の今の値へ移す。境界の作品自身を変えるときはこれを書く。
    expect(
      licenseOptions({ forkedFromLicense: null, parentLicenseNow: "MIT" })
    ).toEqual({ options: LICENSES, basis: "MIT" });
  });
});

describe("licenseFileContent (Gist に書く LICENSE)", () => {
  const ORIGIN = "https://p5stage.example";

  it("識別子・名前・作者・作品の URL・ライセンスの URL を書く", () => {
    const text = licenseFileContent(
      {
        license: "CC-BY-SA-4.0",
        authorLogin: "alice",
        url: sketchUrl(ORIGIN, "AbCdEfGhIjKlMnOp"),
      },
      null
    );

    expect(text).toContain("SPDX-License-Identifier: CC-BY-SA-4.0");
    expect(text).toContain("表示 — 継承");
    expect(text).toContain("https://creativecommons.org/licenses/by-sa/4.0/");
    expect(text).toContain("alice");
    // 改名で変わらない恒久リンク (`/s/<id>`)。
    expect(text).toContain("https://p5stage.example/s/AbCdEfGhIjKlMnOp");
    // 作者が権利を持つ部分だけが対象 (決定 2)。
    expect(text).toContain("作者が権利を持つ部分");
    // 派生でなければ元作品の行は無い。
    expect(text).not.toContain("Derived from");
  });

  it("派生なら元の作者・元作品の URL・元のライセンスを書く", () => {
    const text = licenseFileContent(
      {
        license: "CC-BY-SA-4.0",
        authorLogin: "bob",
        url: sketchUrl(ORIGIN, "ChildChildChild0"),
      },
      licenseFileParent(
        ORIGIN,
        {
          id: "ParentParentPar0",
          ownerLogin: "alice",
          visibility: "public",
          deletedAt: null,
        },
        "CC-BY-SA-4.0"
      )
    );

    expect(text).toContain(
      "Derived from: https://p5stage.example/s/ParentParentPar0"
    );
    expect(text).toContain("Original author: alice");
    expect(text).toContain("Original license: CC-BY-SA-4.0");
  });

  it("限定公開・削除された親の URL は書かない (元の作者は書く)", () => {
    for (const parent of [
      { visibility: "unlisted" as const, deletedAt: null },
      { visibility: "public" as const, deletedAt: 1 },
    ]) {
      const text = licenseFileContent(
        { license: "MIT", authorLogin: "bob", url: "https://x/s/c" },
        licenseFileParent(
          ORIGIN,
          { id: "ParentParentPar0", ownerLogin: "alice", ...parent },
          null
        )
      );
      expect(text).not.toContain("ParentParentPar0");
      expect(text).toContain("Original author: alice");
      expect(text).toContain("未指定");
    }
  });

  it("限定公開の作品は自身の URL も書かない (公開 Gist から辿れてしまうため)", () => {
    const id = "UnlistedSketch01";
    const unlisted = licenseFileContent(
      {
        license: "MIT",
        authorLogin: "alice",
        url: licenseSketchUrl(ORIGIN, { id, visibility: "unlisted" }),
      },
      null
    );
    expect(unlisted).not.toContain(id);
    expect(unlisted).toContain("Author: alice");

    expect(licenseSketchUrl(ORIGIN, { id, visibility: "public" })).toBe(
      `${ORIGIN}/s/${id}`
    );
  });

  it("アセットがあれば名前を並べる。並びは渡した順によらない (#395)", () => {
    const subject = {
      license: "CC-BY-4.0" as const,
      authorLogin: "alice",
      url: null,
    };
    const text = licenseFileContent(
      { ...subject, assets: ["zebra.png", "cat.png", "cat.png"] },
      null
    );
    expect(text).toContain(
      "Assets (files included in this sketch / 作品に含めたファイル):\n- cat.png\n- zebra.png\n"
    );
    // 中身が同じなら同じ文字列 (保存のたびに LICENSE だけの版が積み上がらない)。
    expect(
      licenseFileContent({ ...subject, assets: ["cat.png", "zebra.png"] }, null)
    ).toBe(text);
    // 断りの一般論は並べた後に置く (並べたファイルに当たりうることが読める)。
    expect(text.indexOf("- zebra.png")).toBeLessThan(
      text.indexOf("作者が権利を持つ部分")
    );
  });

  it("アセットが無ければ節を書かない", () => {
    const subject = {
      license: "CC-BY-4.0" as const,
      authorLogin: "alice",
      url: null,
    };
    const text = licenseFileContent({ ...subject, assets: [] }, null);
    expect(text).not.toContain("Assets");
    expect(licenseFileContent(subject, null)).toBe(text);
  });

  it("時刻を入れない (同じ作品なら毎回同じ中身)", () => {
    const subject = {
      license: "MIT" as const,
      authorLogin: "alice",
      url: "https://x/s/a",
    };
    const first = licenseFileContent(subject, null);
    const year = String(new Date().getFullYear());

    expect(licenseFileContent(subject, null)).toBe(first);
    expect(first).not.toContain(year);
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

/**
 * 列 (migrations/0027) の性質。CHECK・既存行が NULL のまま・書き換えで `updated_at` を
 * 動かさないこと・tombstone の親も引けることは SQL の中にあるので、実物の SQLite で確かめる。
 */
describe("D1 の列 (sketches.license)", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const OWNER = 7;
  const OTHER = 8;
  let sqlite: DatabaseSync;
  let db: D1Database;

  function asD1(target: DatabaseSync): D1Database {
    const statement = (sql: string, args: SQLInputValue[]) => ({
      bind: (...next: SQLInputValue[]) => statement(sql, next),
      first: () => Promise.resolve(target.prepare(sql).get(...args) ?? null),
      all: () => Promise.resolve({ results: target.prepare(sql).all(...args) }),
      run: () =>
        Promise.resolve({
          meta: { changes: Number(target.prepare(sql).run(...args).changes) },
        }),
    });
    return {
      prepare: (sql: string) => statement(sql, []),
    } as unknown as D1Database;
  }

  /** 0027 より前のマイグレーションだけを当てる (既存行を作るため)。 */
  function migrate(until: (name: string) => boolean): void {
    for (const name of readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .filter(until)) {
      sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
  }

  const BEFORE = (name: string) => name < "0027";
  const FROM = (name: string) => name >= "0027";

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    db = asD1(sqlite);
    migrate(BEFORE);
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${OWNER}, 'author', NULL, 0, 0), (${OTHER}, 'other', NULL, 0, 0)`
    );
  });

  function insert(id: string, deletedAt: number | null = null): void {
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, gist_id, title, visibility, created_at, updated_at,
            deleted_at)
         VALUES (?, ?, ?, ?, 'public', 0, 5, ?)`
      )
      .run(id, OWNER, `gist-${id}`, id, deletedAt);
  }

  /** 系譜を持つ作品を置く (0027 を当てた後で)。 */
  function insertFork(
    id: string,
    owner: number,
    parent: string | null,
    license: License | null,
    forkedFromLicense: License | null = null,
    deletedAt: number | null = null
  ): void {
    sqlite
      .prepare(
        `INSERT INTO sketches
           (id, owner_id, gist_id, title, visibility, created_at, updated_at,
            forked_from_sketch_id, license, forked_from_license, deleted_at)
         VALUES (?, ?, ?, ?, 'public', 0, 5, ?, ?, ?, ?)`
      )
      .run(
        id,
        owner,
        `gist-${id}`,
        id,
        parent,
        license,
        forkedFromLicense,
        deletedAt
      );
  }

  function stored(id: string): {
    license: string | null;
    forked_from_license: string | null;
    updated_at: number;
  } {
    return sqlite
      .prepare(
        "SELECT license, forked_from_license, updated_at FROM sketches WHERE id = ?"
      )
      .get(id) as {
      license: string | null;
      forked_from_license: string | null;
      updated_at: number;
    };
  }

  it("既存の作品は未指定 (NULL) のまま残る (決定 5)", () => {
    insert("old");
    migrate(FROM);
    expect(stored("old")).toEqual({
      license: null,
      forked_from_license: null,
      updated_at: 5,
    });
  });

  it("5 つの識別子と NULL は入り、それ以外は CHECK で落ちる", () => {
    migrate(FROM);
    insert("a");
    for (const license of LICENSES) {
      sqlite.exec(`UPDATE sketches SET license = '${license}' WHERE id = 'a'`);
    }
    sqlite.exec("UPDATE sketches SET license = NULL WHERE id = 'a'");
    expect(() =>
      sqlite.exec("UPDATE sketches SET license = 'GPL-3.0' WHERE id = 'a'")
    ).toThrow();
    expect(() =>
      sqlite.exec(
        "UPDATE sketches SET forked_from_license = 'cc-by-sa-4.0' WHERE id = 'a'"
      )
    ).toThrow();
  });

  it("持ち主は書き換えられ、updated_at は動かない", async () => {
    migrate(FROM);
    insert("a");
    expect(await setSketchLicense(db, "a", OWNER, "MIT", "CC-BY-4.0")).toBe(
      true
    );
    expect(stored("a")).toEqual({
      license: "MIT",
      forked_from_license: "CC-BY-4.0",
      updated_at: 5,
    });
  });

  it("凍結した作品 (Gist が消えた) には書けない", async () => {
    migrate(FROM);
    insert("frozen");
    sqlite.exec("UPDATE sketches SET gist_deleted_at = 1 WHERE id = 'frozen'");
    expect(await setSketchLicense(db, "frozen", OWNER, "MIT", null)).toBe(
      false
    );
    expect(stored("frozen").license).toBeNull();
  });

  it("持ち主でない・削除した作品には書けない", async () => {
    migrate(FROM);
    insert("a");
    insert("gone", 1);
    expect(await setSketchLicense(db, "a", OTHER, "MIT", null)).toBe(false);
    expect(await setSketchLicense(db, "gone", OWNER, "MIT", null)).toBe(false);
    expect(stored("a").license).toBeNull();
  });

  it("派生元は削除した作品 (tombstone) でも引ける", async () => {
    migrate(FROM);
    insert("gone", 1);
    sqlite.exec("UPDATE sketches SET license = 'CC0-1.0' WHERE id = 'gone'");
    expect(await getLicenseParent(db, "gone")).toMatchObject({
      id: "gone",
      ownerId: OWNER,
      ownerLogin: "author",
      license: "CC0-1.0",
      deletedAt: 1,
    });
    expect(await getLicenseParent(db, "missing")).toBeNull();
  });

  describe("縛りの境界 (getLicenseBoundary)", () => {
    beforeEach(() => migrate(FROM));

    it("派生でない作品・自分の作品だけの系譜には境界が無い (5 つ自由)", async () => {
      insertFork("root", OWNER, null, "CC-BY-SA-4.0");
      insertFork("mine1", OWNER, "root", "MIT", "CC-BY-SA-4.0");
      insertFork("mine2", OWNER, "mine1", "CC0-1.0", "MIT");

      expect(await getLicenseBoundary(db, "root")).toBeNull();
      expect(await getLicenseBoundary(db, "mine2")).toBeNull();
      expect(
        licenseOptions(await getLicenseBoundary(db, "mine2")).options
      ).toEqual(LICENSES);
    });

    it("自分の作品を挟んでも、他人の SA の作品からの縛りを引き継ぐ", async () => {
      // B が A の SA の作品から C を派生させ、C からさらに自分で D を作った。
      insertFork("a", OTHER, null, "CC-BY-SA-4.0");
      insertFork("c", OWNER, "a", "CC-BY-SA-4.0", "CC-BY-SA-4.0");
      insertFork("d", OWNER, "c", "CC-BY-SA-4.0", "CC-BY-SA-4.0");

      expect(await getLicenseBoundary(db, "d")).toEqual({
        sketchId: "c",
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: "CC-BY-SA-4.0",
      });
      expect(licenseOptions(await getLicenseBoundary(db, "d")).options).toEqual(
        ["CC-BY-SA-4.0"]
      );
    });

    it("未指定の他人の作品からの系譜は、自分の作品を挟んでも未指定に固定", async () => {
      insertFork("a", OTHER, null, null);
      insertFork("c", OWNER, "a", null, null);
      insertFork("d", OWNER, "c", null, null);

      const boundary = await getLicenseBoundary(db, "d");
      expect(boundary?.sketchId).toBe("c");
      expect(licenseOptions(boundary).options).toEqual([]);

      // 親の作者が選んだら、境界の親の今の値で縛り直す。
      sqlite.exec("UPDATE sketches SET license = 'CC-BY-4.0' WHERE id = 'a'");
      expect(licenseOptions(await getLicenseBoundary(db, "d")).options).toEqual(
        LICENSES
      );
    });

    it("削除した作品 (tombstone) を挟んでも辿れる", async () => {
      insertFork("a", OTHER, null, "CC-BY-NC-SA-4.0");
      insertFork("c", OWNER, "a", "CC-BY-NC-SA-4.0", "CC-BY-NC-SA-4.0", 1);
      insertFork("d", OWNER, "c", "CC-BY-NC-SA-4.0", "CC-BY-NC-SA-4.0");

      expect(await getLicenseBoundary(db, "d")).toMatchObject({
        sketchId: "c",
        forkedFromLicense: "CC-BY-NC-SA-4.0",
      });
    });

    it("他人の作品からの直接の派生は自分が境界になる", async () => {
      insertFork("a", OTHER, null, "MIT");
      insertFork("c", OWNER, "a", "CC0-1.0", "MIT");

      expect(await getLicenseBoundary(db, "c")).toEqual({
        sketchId: "c",
        forkedFromLicense: "MIT",
        parentLicenseNow: "MIT",
      });
    });

    it("親の行が無い系譜は境界にする (縛りを外す根拠が無い)", async () => {
      sqlite.exec("PRAGMA foreign_keys = OFF");
      insertFork("orphan", OWNER, "missing", null, "CC-BY-SA-4.0");

      expect(await getLicenseBoundary(db, "orphan")).toEqual({
        sketchId: "orphan",
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: null,
      });
    });

    it("深さの上限を超えた系譜は、縛りを外す側へ倒さない", async () => {
      insertFork("s0", OWNER, null, "MIT");
      for (let i = 1; i <= LICENSE_LINEAGE_MAX_DEPTH + 1; i += 1) {
        insertFork(`s${i}`, OWNER, `s${i - 1}`, "MIT", "MIT");
      }
      const deepest = `s${LICENSE_LINEAGE_MAX_DEPTH + 1}`;

      expect(
        licenseOptions(await getLicenseBoundary(db, deepest)).options
      ).toEqual([]);
      // 上限の内側なら、最後まで辿れて境界は無い。
      expect(
        await getLicenseBoundary(db, `s${LICENSE_LINEAGE_MAX_DEPTH}`)
      ).toBeNull();
    });
  });
});
