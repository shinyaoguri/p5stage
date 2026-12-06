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
  licenseFileContent,
  licenseLabel,
  licenseOptions,
  LICENSES,
  licenseUrl,
  type License,
} from "../src/lib/sketches/license";
import { licenseFileParent, sketchUrl } from "../src/lib/sketches/license-sync";
import { getLicenseParent, setSketchLicense } from "../src/lib/sketches/store";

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

describe("licenseOptions (後から変えるときの選択肢)", () => {
  it("派生でない作品は 5 つのどれにでも変えられる", () => {
    expect(
      licenseOptions({
        own: false,
        isFork: false,
        forkedFromLicense: null,
        parentLicenseNow: null,
      })
    ).toEqual({ options: LICENSES, forkedFromLicense: null });
  });

  it("自分の作品からの派生は縛らない (権利者が同じ)", () => {
    expect(
      licenseOptions({
        own: true,
        isFork: true,
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: "CC-BY-SA-4.0",
      }).options
    ).toEqual(LICENSES);
  });

  it("他人の SA の作品からの派生は SA に固定される", () => {
    expect(
      licenseOptions({
        own: false,
        isFork: true,
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: "CC-BY-SA-4.0",
      })
    ).toEqual({ options: ["CC-BY-SA-4.0"], forkedFromLicense: "CC-BY-SA-4.0" });
  });

  it("親が後からライセンスを変えても、派生した時点の値で縛る", () => {
    // 子が受け取った許しは取り消せない。逆に、親が SA へ締めても子は縛り直さない。
    expect(
      licenseOptions({
        own: false,
        isFork: true,
        forkedFromLicense: "CC-BY-4.0",
        parentLicenseNow: "CC-BY-SA-4.0",
      }).options
    ).toEqual(LICENSES);
    expect(
      licenseOptions({
        own: false,
        isFork: true,
        forkedFromLicense: "CC-BY-SA-4.0",
        parentLicenseNow: "MIT",
      }).options
    ).toEqual(["CC-BY-SA-4.0"]);
  });

  it("未指定の親のままなら変えられない", () => {
    expect(
      licenseOptions({
        own: false,
        isFork: true,
        forkedFromLicense: null,
        parentLicenseNow: null,
      })
    ).toEqual({ options: [], forkedFromLicense: null });
  });

  it("未指定だった親の作者が後で選んだら、親の今の値で縛り直す", () => {
    expect(
      licenseOptions({
        own: false,
        isFork: true,
        forkedFromLicense: null,
        parentLicenseNow: "CC-BY-SA-4.0",
      })
    ).toEqual({ options: ["CC-BY-SA-4.0"], forkedFromLicense: "CC-BY-SA-4.0" });
    // 縛りの根拠 (forkedFromLicense) も親の今の値へ移す。保存側はこれを書く。
    expect(
      licenseOptions({
        own: false,
        isFork: true,
        forkedFromLicense: null,
        parentLicenseNow: "MIT",
      })
    ).toEqual({ options: LICENSES, forkedFromLicense: "MIT" });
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
 * 動かさないこと・墓石の親も引けることは SQL の中にあるので、実物の SQLite で確かめる。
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

  it("持ち主でない・削除した作品には書けない", async () => {
    migrate(FROM);
    insert("a");
    insert("gone", 1);
    expect(await setSketchLicense(db, "a", OTHER, "MIT", null)).toBe(false);
    expect(await setSketchLicense(db, "gone", OWNER, "MIT", null)).toBe(false);
    expect(stored("a").license).toBeNull();
  });

  it("派生元は削除した作品 (墓石) でも引ける", async () => {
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
});
