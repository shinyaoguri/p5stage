/**
 * 止まった Gist の同期を、止まった理由ごとに解消する (#1219 / ADR 0153)。
 *
 * 選べるものがあれば選んで再開し、無ければ控えのまま送り直す。p5stage では解消できない理由と、
 * 作品として成り立たない組み合わせは、何も書き換えずに断る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { unclaimedMessage } from "../src/lib/assets/manifest-check";
import { readSyncState, stopSync } from "../src/lib/sketches/gist-outbox";
import {
  inspectStoppedSync,
  resolveStoppedSync,
} from "../src/lib/sketches/gist-resolve";
import { findRevision } from "../src/lib/sketches/revision-log";

import { git } from "./helpers/fake-gist";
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

describe("競合のほかの理由で止まったとき", () => {
  it("外で index.html を消していたら、p5stage の側に戻せば再開できる", async () => {
    await bench.save(js("// 1\n"));
    bench.gist.edit({ "index.html": null });
    expect(await bench.step()).toMatchObject({ detail: "invalid" });
    const view = await bench.open();
    expect(presets(view)).toMatchObject({ "index.html": "github" });
    const before = bench.snapshot();
    expect(await bench.submit(view, {})).toEqual({
      kind: "invalid",
      message: "index.html がありません",
    });
    expect(bench.snapshot()).toEqual(before);
    await bench.resolve(view, { "index.html": "p5stage" });
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.gist.names(bench.gist.tip())).toContain("index.html");
    // 作品として開けない版は、p5stage の台帳に載せない (載せなければ配らない)。
    expect(await findRevision(bench.db, GIST, view.tip)).toBeNull();
  });

  it("作者が持たない素材を参照する側は選べず、その版は配らない", async () => {
    await bench.save(js("// 1\n"));
    const manifest = JSON.stringify({
      version: 1,
      assets: {
        "a.png": { sha256: "a".repeat(64), size: 1, mime: "image/png" },
      },
    });
    bench.gist.edit({ "assets.json": manifest });
    await bench.step();
    const view = await bench.open();
    expect(await bench.submit(view, {})).toEqual({
      kind: "invalid",
      message: unclaimedMessage(1),
    });
    await bench.resolve(view, { "assets.json": "p5stage" });
    expect((await bench.step()).kind).toBe("synced");
    expect(bench.rows("SELECT * FROM blob_refs")).toEqual([]);
    expect(await findRevision(bench.db, GIST, view.tip)).toBeNull();
    // Gist の履歴からは取り出せる。
    expect(bench.gist.show(view.tip, "assets.json")).toBe(manifest);
  });

  it("読めないファイルは GitHub の今のものを残し、続く保存でも残る", async () => {
    await bench.save(js("// 1\n"));
    const image = new Uint8Array([0x89, 0x50, 0xff, 0xfe, 0]);
    bench.gist.edit({ "photo.png": image });
    expect(await bench.step()).toMatchObject({ detail: "unreadable" });
    const view = await bench.open();
    expect(view.keptNames).toEqual(["photo.png"]);
    await bench.resolve(view, {});
    expect((await bench.step()).kind).toBe("synced");
    await bench.save(js("// 2\n"));
    expect((await bench.step()).kind).toBe("synced");
    for (const sha of bench.gist.history().slice(0, 2)) {
      expect(git(bench.gist.bare, ["show", `${sha}:photo.png`])).toEqual(
        Buffer.from(image)
      );
    }
  });

  it.each(["github", "p5stage"] as const)(
    "両側で変え、GitHub の側が読めなくなったファイルも %s を選べる",
    async (side) => {
      await bench.save(js("// 1\n"));
      const big = "x".repeat(1024 * 1024 + 1);
      bench.gist.edit({ "sketch.js": big });
      await bench.step();
      const view = await bench.open();
      expect(view.files).toMatchObject([
        { name: "sketch.js", remote: null, remoteUnreadable: true },
      ]);
      expect(view.files[0]!.preset).toBeNull();
      await bench.resolve(view, { "sketch.js": side });
      expect((await bench.step()).kind).toBe("synced");
      expect(bench.gist.show(bench.gist.tip(), "sketch.js")).toBe(
        side === "github" ? big : "// 1\n"
      );
      const { kept } = (await readSyncState(bench.db, GIST))!;
      expect(Object.keys(kept)).toEqual(side === "github" ? ["sketch.js"] : []);
    }
  );

  it("履歴が書き換えられて編集元が無ければ、違うファイルを全部選んでもらう", async () => {
    const mine = await bench.save(
      files({ "sketch.js": "// 1\n", "mine.js": "m\n" })
    );
    git(bench.gist.work, ["checkout", "--quiet", "--orphan", "other"]);
    git(bench.gist.work, ["commit", "--quiet", "-m", "rewritten"]);
    git(bench.gist.work, ["push", "--quiet", "--force", "origin", "HEAD:main"]);
    const edited = bench.gist.edit({ "theirs.js": "t\n" });
    const older = bench.gist.history().slice(1);
    expect(await bench.step()).toMatchObject({ detail: "no_base" });
    const view = await bench.open();
    expect(presets(view)).toEqual({
      "sketch.js": null,
      "mine.js": "p5stage",
      "theirs.js": "github",
    });
    const added = (await bench.resolve(view, { "sketch.js": "github" }))!;
    expect((await bench.step()).kind).toBe("synced");
    bench.expectHistory([added, await bench.replaced(mine), edited, ...older]);
  });

  it("GitHub のファイルが 300 を超えていたら出せず、減らせば選べる", async () => {
    await bench.save(js("// 1\n"));
    const many = Array.from({ length: 299 }, (_, i) => [`f${i}.js`, "// f\n"]);
    bench.gist.edit(Object.fromEntries(many) as Record<string, string>);
    await bench.step();
    expect(await inspectStoppedSync(bench.input)).toEqual({
      kind: "blocked",
      reason: "file_list",
    });
    bench.gist.edit(
      Object.fromEntries(many.slice(5).map(([name]) => [name, null]))
    );
    await bench.resolve(await bench.open(), {});
    expect((await bench.step()).kind).toBe("synced");
  });

  it("保存した版のコピーが欠けていたら、何も変えずに断る", async () => {
    const first = await bench.save(js("// 1\n"));
    await bench.save(js("// 2\n"));
    bench.gist.edit({ "sketch.js": "// 外\n" });
    await bench.step();
    const view = await bench.open();
    bench.objects.delete(`gists/${GIST}/${first}.json`);
    const before = bench.snapshot();
    expect(await bench.submit(view, { "sketch.js": "github" })).toEqual({
      kind: "blocked",
      reason: "broken_copy",
    });
    expect(bench.snapshot()).toEqual(before);
  });

  it.each(["branch", "rejected", "missing_copy", "mismatch"] as const)(
    "%s は、控えのまま送り直せる",
    async (reason) => {
      const mine = await bench.save(js("// 1\n"));
      await stopSync(bench.db, GIST, reason, null, Date.now());
      expect((await bench.step()).kind).toBe("idle");
      expect(await inspectStoppedSync(bench.input)).toEqual({
        kind: "retry",
        reason,
      });
      const retry = { tip: null, revision: null, choices: {} };
      expect(await resolveStoppedSync(bench.input, retry)).toEqual({
        kind: "resumed",
        reason,
      });
      expect((await bench.step()).kind).toBe("synced");
      expect(bench.gist.tip()).toBe(mine);
      // もう止まっていない。
      expect((await inspectStoppedSync(bench.input)).kind).toBe("running");
      expect((await resolveStoppedSync(bench.input, retry)).kind).toBe("moved");
    }
  );

  it("応答を失っていた版は重ねず、残りだけを付け直す", async () => {
    const delivered = await bench.save(js("// 1\n"));
    const real = bench.gist.fetcher;
    vi.stubGlobal("fetch", (async (resource, init) => {
      const url = new URL(String(resource));
      if (url.pathname.startsWith("/gists/"))
        return bench.gist.rest(url, ALICE, init);
      const response = await real(resource, init);
      if (init?.method === "POST") throw new TypeError("connection reset");
      return response;
    }) as typeof fetch);
    expect((await bench.step()).kind).toBe("retry");
    vi.stubGlobal("fetch", (async (resource, init) => {
      const url = new URL(String(resource));
      return url.pathname.startsWith("/gists/")
        ? bench.gist.rest(url, ALICE, init)
        : real(resource, init);
    }) as typeof fetch);
    const rest = await bench.save(js("// 2\n"));
    const edited = bench.gist.edit({ "sketch.js": "// 外\n" });
    // 自動の統合が届いた版を控えから消す前に止まった形 (#1185 より前)。
    await stopSync(bench.db, GIST, "diverged", edited, Date.now());
    const view = await bench.open();
    expect(view.pending).toBe(1);
    const added = (await bench.resolve(view, { "sketch.js": "github" }))!;
    expect((await bench.step()).kind).toBe("synced");
    bench.expectHistory([
      added,
      await bench.replaced(rest),
      edited,
      delivered,
      bench.base,
    ]);
  });
});
