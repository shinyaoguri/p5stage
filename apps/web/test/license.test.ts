/**
 * 作品のライセンス (#630 / ADR 0098)。
 *
 * すべての作品が CC BY 4.0 で、作者に選ばせない。ここが緩むと、作品ページ・Gist の
 * `LICENSE`・D1 の記録のどれかが別のライセンスを言い出す。作品ごとの値を持たないので、
 * 押さえるのは「どこで組み立てても CC BY 4.0 になる」ことと、Gist に書く `LICENSE` の中身。
 *
 * D1 の列は、実際のマイグレーションを当てた SQLite で確かめる (`live-reactions.test.ts` と
 * 同じ作法)。
 */

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import {
  LICENSE_NAME,
  LICENSE_SHORT_NAME,
  LICENSE_URL,
  licenseAssetNames,
  licenseAssetNote,
  licenseFileContent,
  SKETCH_LICENSE,
} from "../src/lib/sketches/license";
import { contentFingerprint } from "../src/lib/sketches/fingerprint";
import {
  licenseFileSource,
  licenseSketchUrl,
  licenseTextFor,
  sketchUrl,
} from "../src/lib/sketches/license-sync";
import {
  createSketch,
  createSketchFromGist,
  getLicenseLineage,
} from "../src/lib/sketches/store";

describe("ライセンス (ADR 0098)", () => {
  it("すべての作品が CC BY 4.0", () => {
    expect(SKETCH_LICENSE).toBe("CC-BY-4.0");
    expect(LICENSE_SHORT_NAME).toBe("CC BY 4.0");
    expect(LICENSE_NAME).toBe("Creative Commons Attribution 4.0 International");
    expect(LICENSE_URL).toBe("https://creativecommons.org/licenses/by/4.0/");
  });
});

describe("licenseAssetNote (アセットを使う作品の断り — #395)", () => {
  it("使っている数と、出典を書くことを言う", () => {
    expect(licenseAssetNote(2)).toContain("2 個");
    expect(licenseAssetNote(2)).toContain("出典");
  });

  it("使っていなければ (読めない数も) 何も言わない", () => {
    for (const count of [0, -1, 1.5, Number.NaN]) {
      expect(licenseAssetNote(count)).toBeNull();
    }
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

describe("licenseFileContent (Gist に書く LICENSE)", () => {
  const ORIGIN = "https://p5stage.example";

  it("識別子・名前・作者・作品の URL・ライセンスの URL を書く", () => {
    const text = licenseFileContent(
      {
        authorLogin: "alice",
        url: sketchUrl(ORIGIN, "AbCdEfGhIjKlMnOp"),
      },
      []
    );

    // どの作品も CC BY 4.0 (ADR 0098)。
    expect(text).toContain("SPDX-License-Identifier: CC-BY-4.0");
    expect(text).toContain(
      "License: Creative Commons Attribution 4.0 International"
    );
    expect(text).toContain("https://creativecommons.org/licenses/by/4.0/");
    expect(text).toContain("alice");
    // 改名で変わらない恒久リンク (`/s/<id>`)。
    expect(text).toContain("https://p5stage.example/s/AbCdEfGhIjKlMnOp");
    // 作者が権利を持つ部分だけが対象 (決定 2)。
    expect(text).toContain("作者が権利を持つ部分");
    // 派生でなければ元作品の行は無い。
    expect(text).not.toContain("Derived from");
  });

  it("派生なら元の作者・元作品の URL を書く (CC BY のクレジット)", () => {
    const text = licenseFileContent(
      {
        authorLogin: "bob",
        url: sketchUrl(ORIGIN, "ChildChildChild0"),
      },
      [
        licenseFileSource(
          ORIGIN,
          {
            id: "ParentParentPar0",
            ownerLogin: "alice",
            visibility: "public",
            deletedAt: null,
          },
          null
        ),
      ]
    );

    expect(text).toContain(
      "Derived from: https://p5stage.example/s/ParentParentPar0"
    );
    expect(text).toContain("Original author: alice");
    // 親も同じ CC BY 4.0 なので、元のライセンスの行は書かない。
    expect(text).not.toContain("Original license");
  });

  it("限定公開・削除された親の URL は書かない (元の作者は書く)", () => {
    for (const parent of [
      { visibility: "unlisted" as const, deletedAt: null },
      { visibility: "public" as const, deletedAt: 1 },
    ]) {
      const text = licenseFileContent(
        { authorLogin: "bob", url: "https://x/s/c" },
        [
          licenseFileSource(
            ORIGIN,
            { id: "ParentParentPar0", ownerLogin: "alice", ...parent },
            null
          ),
        ]
      );
      expect(text).not.toContain("ParentParentPar0");
      expect(text).toContain("Original author: alice");
    }
  });

  it("限定公開の作品は自身の URL も書かない (公開 Gist から辿れてしまうため)", () => {
    const id = "UnlistedSketch01";
    const unlisted = licenseFileContent(
      {
        authorLogin: "alice",
        url: licenseSketchUrl(ORIGIN, { id, visibility: "unlisted" }),
      },
      []
    );
    expect(unlisted).not.toContain(id);
    expect(unlisted).toContain("Author: alice");

    expect(licenseSketchUrl(ORIGIN, { id, visibility: "public" })).toBe(
      `${ORIGIN}/s/${id}`
    );
  });

  it("アセットがあれば名前を並べる。並びは渡した順によらない (#395)", () => {
    const subject = {
      authorLogin: "alice",
      url: null,
    };
    const text = licenseFileContent(
      { ...subject, assets: ["zebra.png", "cat.png", "cat.png"] },
      []
    );
    expect(text).toContain(
      "Assets (files included in this sketch / 作品に含めたファイル):\n- cat.png\n- zebra.png\n"
    );
    // 中身が同じなら同じ文字列 (保存のたびに LICENSE だけの版が積み上がらない)。
    expect(
      licenseFileContent({ ...subject, assets: ["cat.png", "zebra.png"] }, [])
    ).toBe(text);
    // 断りの一般論は並べた後に置く (並べたファイルに当たりうることが読める)。
    expect(text.indexOf("- zebra.png")).toBeLessThan(
      text.indexOf("作者が権利を持つ部分")
    );
  });

  it("アセットが無ければ節を書かない", () => {
    const subject = {
      authorLogin: "alice",
      url: null,
    };
    const text = licenseFileContent({ ...subject, assets: [] }, []);
    expect(text).not.toContain("Assets");
    expect(licenseFileContent(subject, [])).toBe(text);
  });

  it("時刻を入れない (同じ作品なら毎回同じ中身)", () => {
    const subject = {
      authorLogin: "alice",
      url: "https://x/s/a",
    };
    const first = licenseFileContent(subject, []);
    const year = String(new Date().getFullYear());

    expect(licenseFileContent(subject, [])).toBe(first);
    expect(first).not.toContain(year);
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

/**
 * 列の性質。CC BY 4.0 に一本化したので、作品の行は常に 'CC-BY-4.0' を持ち、選ぶことを
 * 前提にした列 (`forked_from_license`・`studios.default_license`) は 0045 で落ちている。
 */
describe("D1 の列 (sketches.license)", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const OWNER = 7;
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

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    db = asD1(sqlite);
    for (const name of readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      sqlite.exec(readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    sqlite.exec(
      `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
       VALUES (${OWNER}, 'author', NULL, 0, 0)`
    );
  });

  function columns(table: string): string[] {
    return sqlite
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => String(row.name));
  }

  function storedLicense(id: string): unknown {
    return sqlite.prepare("SELECT license FROM sketches WHERE id = ?").get(id)
      ?.license;
  }

  it("選ぶことを前提にした列は落ちている (0045)", () => {
    expect(columns("sketches")).toContain("license");
    expect(columns("sketches")).not.toContain("forked_from_license");
    expect(columns("studios")).not.toContain("default_license");
  });

  it("新しく作る作品は CC BY 4.0 で記録する", async () => {
    const sketch = await createSketch(
      db,
      OWNER,
      { title: "t", description: "", visibility: "public" },
      0
    );
    expect(storedLicense(sketch.id)).toBe("CC-BY-4.0");
  });

  it("取り込み・派生 (Gist から作る作品) も CC BY 4.0 で記録する", async () => {
    const parent = await createSketch(
      db,
      OWNER,
      { title: "p", description: "", visibility: "public" },
      0
    );
    const adopted = await createSketchFromGist(
      db,
      OWNER,
      { title: "a", description: "", visibility: "unlisted" },
      "gist-adopted",
      false,
      0
    );
    const forked = await createSketchFromGist(
      db,
      OWNER,
      { title: "f", description: "", visibility: "public" },
      "gist-forked",
      false,
      0,
      { sketchId: parent.id, revision: "rev", digest: "d" }
    );
    expect(storedLicense(adopted.id)).toBe("CC-BY-4.0");
    expect(storedLicense(forked.id)).toBe("CC-BY-4.0");
  });

  it("系譜は近い順に、自分から先祖まで辿る。削除した作品 (tombstone) も引く", async () => {
    sqlite.exec(
      `INSERT INTO sketches
         (id, owner_id, gist_id, title, visibility, created_at, updated_at,
          deleted_at, forked_from_sketch_id, forked_from_digest)
       VALUES ('root', ${OWNER}, 'gist-root', 'r', 'public', 0, 5, NULL, NULL, NULL),
              ('gone', ${OWNER}, 'gist-gone', '', 'public', 0, 5, 1, 'root', 'd1'),
              ('leaf', ${OWNER}, 'gist-leaf', 'l', 'unlisted', 0, 5, NULL, 'gone', 'd2')`
    );
    expect(await getLicenseLineage(db, "leaf")).toEqual([
      {
        id: "leaf",
        ownerLogin: "author",
        visibility: "unlisted",
        deletedAt: null,
        forkedFromDigest: "d2",
      },
      {
        id: "gone",
        ownerLogin: "author",
        visibility: "public",
        deletedAt: 1,
        forkedFromDigest: "d1",
      },
      {
        id: "root",
        ownerLogin: "author",
        visibility: "public",
        deletedAt: null,
        forkedFromDigest: null,
      },
    ]);
    expect(await getLicenseLineage(db, "missing")).toEqual([]);
  });

  /**
   * 派生の派生でも、上流の作者と変更の表示を `LICENSE` に残す (#709)。CC BY 4.0 は、受け取った
   * 作者の表示と、それまでの変更の表示を維持することを求める (第 3 条 (a)(1))。
   */
  describe("派生が続いた作品の LICENSE (licenseTextFor)", () => {
    const ORIGIN = "https://p5stage.example";
    const LOGINS = ["alice", "bob", "carol", "dave"] as const;

    /** 中身が世代ごとに違う作品のファイル。 */
    const filesOf = (mark: string) => ({
      "index.html": "<!doctype html>",
      "sketch.js": `circle(${mark}, 0, 1);`,
    });

    /** 作品を 1 つ置く。`from` は派生元と、派生した時点の中身。 */
    async function put(
      id: string,
      owner: number,
      options: {
        visibility?: "public" | "unlisted";
        from?: { id: string; mark: string };
      } = {}
    ): Promise<void> {
      await createSketchFromGist(
        db,
        owner,
        {
          title: "t",
          description: "",
          visibility: options.visibility ?? "public",
        },
        `gist-${id}`,
        false,
        0,
        options.from === undefined
          ? null
          : {
              sketchId: options.from.id,
              revision: "rev",
              digest: await contentFingerprint(filesOf(options.from.mark)),
            },
        id
      );
    }

    beforeEach(() => {
      LOGINS.forEach((login, index) => {
        sqlite.exec(
          `INSERT INTO users (id, login, avatar_url, created_at, updated_at)
           VALUES (${String(100 + index)}, '${login}', NULL, 0, 0)`
        );
      });
    });

    /** これから作る派生の `LICENSE` (派生の直後)。 */
    const atFork = (parent: string, login: string, mark: string) =>
      licenseTextFor(
        db,
        ORIGIN,
        { id: "new", visibility: "public" },
        login,
        filesOf(mark),
        { newForkOf: parent }
      );

    /** 保存のときの `LICENSE`。 */
    const atSave = (id: string, login: string, mark: string) =>
      licenseTextFor(
        db,
        ORIGIN,
        { id, visibility: "public" },
        login,
        filesOf(mark)
      );

    it("3 世代: 派生の直後も次の保存の後も、直接の親と最初の作者が残る", async () => {
      await put("a", 100);
      await put("b", 101, { from: { id: "a", mark: "1" } });

      // bob が中身を 1 → 2 に変えた作品を、carol が派生させる。
      const forked = await atFork("b", "carol", "2");
      await put("new", 102, { from: { id: "b", mark: "2" } });
      const saved = await atSave("new", "carol", "3");

      for (const text of [forked, saved]) {
        expect(text).toContain("Author: carol (https://github.com/carol)");
        expect(text).toContain(`Derived from: ${ORIGIN}/s/b`);
        expect(text).toContain("Original author: bob (https://github.com/bob)");
        expect(text).toContain(
          [
            "- Author: alice (https://github.com/alice)",
            `  Sketch: ${ORIGIN}/s/a`,
            "  Changes: modified by bob",
          ].join("\n")
        );
      }
      // 自分の変更は、中身を変えた保存から書く。
      expect(forked).not.toContain("modified by carol");
      expect(saved).toContain(
        [
          "Original author: bob (https://github.com/bob)",
          "Changes: modified by carol",
        ].join("\n")
      );
      // 変えずに保存しても LICENSE は派生の直後と同じ (LICENSE だけの版が積み上がらない)。
      expect(await atSave("new", "carol", "2")).toBe(forked);
    });

    it("4 世代: 近い順に全員が残り、変えていない世代には変更の表示を付けない", async () => {
      await put("a", 100);
      await put("b", 101, { from: { id: "a", mark: "1" } });
      await put("c", 102, { from: { id: "b", mark: "1" } });
      const text = await atFork("c", "dave", "5");

      expect(text).toContain("Original author: carol");
      expect(text.indexOf("Author: bob")).toBeGreaterThan(0);
      expect(text.indexOf("Author: alice")).toBeGreaterThan(
        text.indexOf("Author: bob")
      );
      // carol は 1 → 5 に変えた。bob は alice の中身を変えていない。
      expect(text).toContain("modified by carol");
      expect(text).not.toContain("modified by bob");
    });

    it("限定公開・削除した上流は、URL を書かずに作者だけ残す", async () => {
      await put("a-unlisted", 100, { visibility: "unlisted" });
      await put("b-deleted", 101, { from: { id: "a-unlisted", mark: "1" } });
      await put("c", 102, { from: { id: "b-deleted", mark: "2" } });
      sqlite.exec(`UPDATE sketches SET deleted_at = 1 WHERE id = 'b-deleted'`);

      const text = await atFork("c", "dave", "3");
      expect(text).toContain("Author: bob");
      expect(text).toContain("Author: alice");
      expect(text).not.toContain("a-unlisted");
      expect(text).not.toContain("b-deleted");
      // 間の世代が消えても、変更の表示は残る。
      expect(text).toContain("modified by bob");
    });

    it("派生した時点の中身が分からない世代は、変えたとも言わない", async () => {
      await put("a", 100);
      await put("b", 101, { from: { id: "a", mark: "1" } });
      sqlite.exec(
        `UPDATE sketches SET forked_from_digest = NULL WHERE id = 'b'`
      );
      const text = await atFork("b", "carol", "2");
      expect(text).toContain("Author: alice");
      expect(text).not.toContain("modified by");

      // 間の世代の分からなさが、その上流を「変えた」ことにしない。
      await put("x", 100);
      await put("y", 101, { from: { id: "x", mark: "1" } });
      await put("z", 102, { from: { id: "y", mark: "1" } });
      sqlite.exec(
        `UPDATE sketches SET forked_from_digest = NULL WHERE id = 'z'`
      );
      expect(await atFork("z", "dave", "2")).not.toContain("modified by");
    });

    it("派生でない作品には、派生元も変更の表示も書かない", async () => {
      await put("a", 100);
      const text = await atSave("a", "alice", "9");
      expect(text).not.toContain("Derived from");
      expect(text).not.toContain("Earlier sources");
      expect(text).not.toContain("modified by");
    });
  });
});
