/**
 * 止まった Gist の同期を、選んだ結果で解消する (#1219 / ADR 0153)。
 *
 * 約束は次のとおり。競合のほかの理由は
 * `gist-resolve-reasons.test.ts`、選んでいる間に動いたときと版の ID を引く側は `gist-resolve-races.test.ts`。
 *
 * - 途中の版は中身も順序も変えずに全部届き、選んだ結果が最後の 1 版になる
 * - 選ばなかった側は、GitHub の先端か、付け直した最後の版から取り出せる
 * - 断ったときは何も書き換えない
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startSync } from "../src/lib/sketches/gist-outbox";
import { listRevisions } from "../src/lib/sketches/revision-log";
import { getRevision } from "../src/lib/sketches/revision-store";

import {
  ALICE,
  files,
  GIST,
  js,
  presets,
  syncBench,
  type SyncBench,
} from "./helpers/sync-bench";

vi.mock("cloudflare:workers", () => ({
  env: { PUBLIC_WEB_ORIGIN: "http://localhost:4321" },
  waitUntil: () => undefined,
}));

let bench: SyncBench;
beforeEach(async () => {
  bench = await syncBench();
});
afterEach(() => bench.dispose());

describe("競合したファイルを選んで再開する", () => {
  /** sketch.js が競合し、keep.js は GitHub だけ、mine.js は p5stage だけが変えた。 */
  async function conflicted() {
    await startSync(
      bench.db,
      GIST,
      ALICE,
      bench.gist.edit({ "keep.js": "// k\n" }),
      Date.now()
    );
    const keep = { "keep.js": "// k\n" };
    const local = [
      await bench.save(files({ ...keep, "sketch.js": "// 1\n" })),
      await bench.save(
        files({ ...keep, "sketch.js": "// 2\n", "mine.js": "m\n" })
      ),
      await bench.save(
        files({ ...keep, "sketch.js": "// 3\n", "mine.js": "n\n" })
      ),
    ];
    const edited = bench.gist.edit({
      "sketch.js": "// 外\n",
      "keep.js": "// 外\n",
    });
    expect(await bench.step()).toMatchObject({
      kind: "stopped",
      detail: "conflict",
    });
    const older = bench.gist.history().slice(1);
    return { local, edited, older };
  }

  it.each([
    ["github", "// 外\n"],
    ["p5stage", "// 3\n"],
  ] as const)(
    "%s の側を選ぶと、途中の版ごと順に届き、両側の中身が履歴に残る",
    async (side, chosen) => {
      const { local, edited, older } = await conflicted();
      const view = await bench.open();
      expect(view).toMatchObject({ tip: edited, revision: local[2] });
      expect(view.pending).toBe(3);
      expect(presets(view)).toEqual({
        "sketch.js": null,
        "keep.js": "github",
        "mine.js": "p5stage",
      });

      const added = (await bench.resolve(view, { "sketch.js": side }))!;
      expect(bench.gist.tip()).toBe(edited);
      expect(await bench.step()).toMatchObject({
        kind: "synced",
        revisions: 4,
      });

      const next = await Promise.all(local.map(bench.replaced));
      bench.expectHistory([added, ...[...next].reverse(), edited, ...older]);
      // 途中の版は、作者が動かしたときの中身のまま。
      expect(next.map((sha) => bench.gist.show(sha, "sketch.js"))).toEqual([
        "// 1\n",
        "// 2\n",
        "// 3\n",
      ]);
      expect(bench.gist.show(next[2]!, "keep.js")).toBe("// k\n");
      expect(bench.gist.show(added, "sketch.js")).toBe(chosen);
      expect(bench.gist.show(added, "keep.js")).toBe("// 外\n");
      expect(bench.gist.show(added, "mine.js")).toBe("n\n");
      expect(bench.gist.names(added)).toEqual(
        expect.arrayContaining(["LICENSE", "!sample.md"])
      );
      // 選ばなかった側は、p5stage のコピーからも取り出せる。
      expect(
        (
          await getRevision(
            { db: bench.db, bucket: bench.bucket },
            GIST,
            edited
          )
        )?.["sketch.js"]
      ).toBe("// 外\n");
      expect(
        (
          await getRevision(
            { db: bench.db, bucket: bench.bucket },
            GIST,
            next[2]!
          )
        )?.["sketch.js"]
      ).toBe("// 3\n");
      expect(
        (await listRevisions(bench.db, GIST, 50)).map((entry) => entry.revision)
      ).toEqual([added, next[2], next[1], next[0], edited, bench.base]);
      // 続けて保存できる。
      const saved = await bench.save(js("// 4\n"));
      expect((await bench.step()).kind).toBe("synced");
      expect(bench.gist.tip()).toBe(saved);
    }
  );

  it("片側だけの変更も選び直せる", async () => {
    await conflicted();
    const added = (await bench.resolve(await bench.open(), {
      "sketch.js": "p5stage",
      "keep.js": "p5stage",
      "mine.js": "github",
    }))!;
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.show(added, "keep.js")).toBe("// k\n");
    expect(bench.gist.names(added)).not.toContain("mine.js");
  });

  it("選んだ結果が最後の版と同じなら、版を足さない", async () => {
    const mine = await bench.save(js("// 1\n"));
    const edited = bench.gist.edit({ "sketch.js": "// 外\n" });
    await bench.step();
    expect(
      await bench.resolve(await bench.open(), { "sketch.js": "p5stage" })
    ).toBeNull();
    expect((await bench.step()).kind).toBe("synced");
    bench.expectHistory([await bench.replaced(mine), edited, bench.base]);
  });

  it.each([
    ["手元で編集し、外で削除", "手元\n", null],
    ["手元で削除し、外で編集", null, "外\n"],
  ] as const)(
    "%s したファイルを、消す・残すで選べる",
    async (_, here, there) => {
      const start = bench.gist.edit({ "a.js": "a\n" });
      await startSync(bench.db, GIST, ALICE, start, Date.now());
      await bench.save(files(here === null ? {} : { "a.js": here }));
      bench.gist.edit({ "a.js": there });
      await bench.step();
      const view = await bench.open();
      expect(view.files).toEqual([
        {
          name: "a.js",
          local: here,
          remote: there,
          remoteUnreadable: false,
          preset: null,
        },
      ]);
      await bench.resolve(view, {
        "a.js": here === null ? "p5stage" : "github",
      });
      expect((await bench.step()).kind).toBe("synced");
      expect(bench.gist.names(bench.gist.tip())).not.toContain("a.js");
    }
  );

  it("途中の版だけの競合なら、選ばずに再開できる", async () => {
    const local = [
      await bench.save(js("// 途中\n")),
      await bench.save(files({})),
    ];
    const edited = bench.gist.edit({ "sketch.js": "// 外\n" });
    expect(await bench.step()).toMatchObject({ detail: "conflict" });
    const view = await bench.open();
    expect(presets(view)).toEqual({ "sketch.js": "github" });
    const added = (await bench.resolve(view, {}))!;
    await bench.step();
    const next = await Promise.all(local.map(bench.replaced));
    bench.expectHistory([added, next[1]!, next[0]!, edited, bench.base]);
    expect(bench.gist.show(next[0]!, "sketch.js")).toBe("// 途中\n");
    expect(bench.gist.show(added, "sketch.js")).toBe("// 外\n");
  });

  it("p5stage が書く LICENSE だけの競合は選ばせず、元へ戻す", async () => {
    await bench.save(js("// 1\n"));
    bench.gist.edit({ LICENSE: "外で書いた\n" });
    await bench.step();
    const view = await bench.open();
    expect(presets(view)).toEqual({ "sketch.js": "p5stage" });
    await bench.resolve(view, {});
    await bench.step();
    expect(bench.gist.show(bench.gist.tip(), "LICENSE")).toBe("CC BY 4.0\n");
  });

  it("選んでいないファイルがあれば断り、何も変えない", async () => {
    await conflicted();
    const view = await bench.open();
    const before = bench.snapshot();
    expect(await bench.submit(view, {})).toEqual({
      kind: "unchosen",
      names: ["sketch.js"],
    });
    expect(bench.snapshot()).toEqual(before);
  });
});
