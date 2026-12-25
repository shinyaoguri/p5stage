/**
 * 実行した版が欠けず・重ならず・順番どおりに受け取られること (#1228 / ADR 1228)。
 *
 * 保存の段取り (`SketchSaver`)・端末に残す列 (`RunJournal`) を実物のまま、偽の時計と、編集元の版と
 * 保存の ID を本物と同じ決まりで見るサーバーにつなぐ。通信断・応答だけの喪失・サーバーの不調・
 * 制限の待ち・落ちたタブ・2 つのタブを、決め打ちの筋書きと、乱数で組んだ筋書きの両方で流す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DraftLock, heldDraftKeys } from "../src/scripts/draft/draft-lock";
import { RunJournal } from "../src/scripts/sketch/run-journal";
import {
  decodeRunGroup,
  MAX_GROUP_BYTES,
  MAX_GROUP_RUNS,
} from "../src/lib/sketches/run-group";
import { SketchSaver } from "../src/scripts/sketch/sketch-saver";

import { memoryLocks, memoryRunStorage } from "./helpers/run-memory";

const SKETCH = "SKETCH0000000000";
const MINUTE = 60_000;

type Files = Record<string, string>;
const code = (text: string): Files => ({ "sketch.js": text });

/** 1 回の要求の行方。`lost` は受け取った後に応答だけが失われる。 */
type Fate = "ok" | "offline" | "lost" | "down" | "limited";

function fakeServer(route: "push" | "patch") {
  const versions: { files: Files; saveId: string | null }[] = [
    { files: code("// 0"), saveId: null },
  ];
  const state = {
    fate: (() => "ok") as () => Fate,
    /** 受け取った保存の ID を覚えるか。偽なら、直接書く経路で ID を残す前に途切れた場合。 */
    receipts: true,
    requests: 0,
    loggedOut: false,
    /** まとめて受け取る口 (#913) の答え。`missing` は口の無い古いサーバー。 */
    batch: "ok" as "ok" | "missing" | "unavailable",
  };
  /** 受け取った要求ごとの、版の数・急ぎか・時刻・`keepalive` か。 */
  const groups: {
    size: number;
    urgent: boolean;
    at: number;
    keepalive: boolean;
  }[] = [];
  const gistAt = (index: number) => ({
    id: "gist",
    url: "https://gist.github.com/u/gist",
    revision: `r${index}`,
    committedAt: index,
  });
  const answer = (ids: readonly string[], first: number) =>
    Response.json({
      gist: gistAt(first + ids.length - 1),
      revisions: ids.map((id, index) => ({
        id,
        revision: `r${first + index}`,
      })),
      ...(route === "push"
        ? { sync: { pending: 0, stopped: null, signedOut: false } }
        : {}),
    });
  const refuse = (status: number, error: string, extra: object = {}) =>
    Response.json({ error, message: error, ...extra }, { status });

  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/sync")) return Response.json({});
    state.requests += 1;
    const fate = state.fate();
    if (fate === "offline") throw new TypeError("Failed to fetch");
    if (state.loggedOut) return refuse(401, "unauthorized");
    if (fate === "down") return refuse(503, "save_unavailable");
    const body = JSON.parse(String(init.body)) as {
      files: Files;
      baseRevision: string;
      saveId: string;
      urgent?: boolean;
    };
    let runs: readonly { saveId: string; files: Files }[] = [body];
    if (url.endsWith("/runs")) {
      if (route === "patch" || state.batch === "unavailable") {
        return refuse(409, "batch_unavailable");
      }
      if (state.batch === "missing") return new Response("", { status: 404 });
      const group = decodeRunGroup(body, Date.now());
      if (group.kind !== "ok") return refuse(400, "invalid_runs");
      expect(group.runs.length).toBeGreaterThan(1);
      runs = group.runs;
    }
    // 中身の無いファイルは受け取れない。
    const broken = runs.find(({ files }) => files["sketch.js"] === "");
    if (broken !== undefined) {
      return refuse(400, "empty_file", { runId: broken.saveId });
    }
    const latest = versions.length - 1;
    if (body.baseRevision !== `r${latest}`) {
      // 先頭から続く、受け取り済みの分だけを答える。
      const ids = runs.map(({ saveId }) => saveId);
      const first = state.receipts
        ? versions.findIndex(({ saveId }) => saveId === ids[0])
        : -1;
      if (first >= 0) {
        const end = ids.findIndex(
          (id, n) => versions[first + n]?.saveId !== id
        );
        return answer(end === -1 ? ids : ids.slice(0, end), first);
      }
      return refuse(409, "revision_conflict", {
        currentRevision: `r${latest}`,
      });
    }
    if (fate === "limited") {
      const response = refuse(429, "save_rate_limit");
      response.headers.set("Retry-After", "30");
      return response;
    }
    versions.push(...runs.map(({ files, saveId }) => ({ files, saveId })));
    groups.push({
      size: runs.length,
      urgent: body.urgent === true,
      at: Date.now(),
      keepalive: init.keepalive === true,
    });
    if (fate === "lost") throw new TypeError("Failed to fetch");
    return answer(
      runs.map(({ saveId }) => saveId),
      latest + 1
    );
  });
  return {
    state,
    route,
    versions,
    groups,
    latest: () => ({
      gist: gistAt(versions.length - 1),
      files: versions.at(-1)!.files,
    }),
    /** 受け取った版の sketch.js (最初の版を除く)。 */
    received: () => versions.slice(1).map(({ files }) => files["sketch.js"]),
  };
}
type Server = ReturnType<typeof fakeServer>;

function device(server: Server) {
  const memory = memoryRunStorage();
  const locks = memoryLocks();

  /** 作品を開く。`edit.astro` と同じく、残っていた列があればその編集元から始める。 */
  async function open() {
    const { manager, crash } = locks.tab();
    const journal = new RunJournal({
      storage: memory.storage,
      createLock: () => new DraftLock(manager),
      heldKeys: () => heldDraftKeys(manager),
    });
    const left = await journal.claim(SKETCH);
    const latest = server.latest();
    let current: Files = left?.runs.at(-1)?.files ?? latest.files;
    const conflicts: string[] = [];
    const saver = new SketchSaver({
      sketchId: SKETCH,
      getFiles: () => current,
      onState: () => {},
      onConflict: (revision) => {
        conflicts.push(revision);
        const now = server.latest();
        saver.acceptLatest(now.gist.revision, now.files);
      },
      journal,
    });
    saver.adopt(
      SKETCH,
      left?.gist ?? latest.gist,
      left?.baseFiles ?? latest.files,
      server.route === "push"
        ? { pending: 0, stopped: null, signedOut: false }
        : null
    );
    if (left !== null) saver.restoreRuns(left);
    return {
      saver,
      conflicts,
      left,
      edit(files: Files) {
        current = files;
        saver.markDirty();
      },
      run(text: string) {
        if (current["sketch.js"] !== text) {
          current = { ...current, ...code(text) };
          saver.markDirty();
        }
        saver.scheduleSave(current);
      },
      /** 応答を待っている途中でも、何も言わずに落ちる (タイマーは 1 つのタブだけの試験で使う)。 */
      async crash() {
        await vi.advanceTimersByTimeAsync(0);
        vi.clearAllTimers();
        crash();
      },
    };
  }
  return { open, ...memory };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 26) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("通信が切れている間の実行", () => {
  it("途中の版を全部残し、戻ったら順に送る。待たずに送り直す口もある", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    server.state.fate = () => "offline";
    for (const text of ["// 1", "// 2", "// 1", "// 3"]) {
      tab.run(text);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(server.received()).toEqual([]);
    expect(tab.saver.state.status).toBe("error");
    expect(tab.saver.hasUnsentChanges).toBe(true);

    server.state.fate = () => "ok";
    tab.saver.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.received()).toEqual(["// 1", "// 2", "// 1", "// 3"]);
    expect(tab.saver.state.status).toBe("saved");
    expect(tab.saver.hasUnsentChanges).toBe(false);
  });

  it("何もしなくても間隔を延ばして送り直し、延ばすのは 5 分まで", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    server.state.fate = () => "down";
    tab.run("// 1");
    const at: number[] = [];
    const start = Date.now();
    for (let seen = 0; Date.now() - start < 30 * MINUTE;) {
      await vi.advanceTimersByTimeAsync(500);
      if (server.state.requests === seen) continue;
      seen = server.state.requests;
      at.push((Date.now() - start) / 1000);
    }
    const gaps = at.slice(1).map((time, index) => time - at[index]!);
    expect(gaps.slice(0, 7)).toEqual([5, 10, 20, 40, 80, 160, 300]);
    expect(new Set(gaps.slice(7))).toEqual(new Set([300]));

    server.state.fate = () => "ok";
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(server.received()).toEqual(["// 1"]);
  });
});

describe("応答だけが失われたとき", () => {
  it("送り直しは自分の保存と分かり、版は重ならず、競合とも言わない", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    server.state.fate = () => "lost";
    tab.run("// 1");
    await vi.advanceTimersByTimeAsync(2000);
    server.state.fate = () => "ok";
    tab.run("// 2");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.received()).toEqual(["// 1", "// 2"]);
    expect(server.groups.map(({ size }) => size)).toEqual([1, 1]);
    expect(tab.conflicts).toEqual([]);
  });

  it("サーバーが ID を残せていなくても、最新の版と同じ中身なら届いていたとみなす", async () => {
    const server = fakeServer("patch");
    server.state.receipts = false;
    const tab = await device(server).open();
    server.state.fate = () => "lost";
    tab.run("// 1");
    await vi.advanceTimersByTimeAsync(2000);
    server.state.fate = () => "ok";
    tab.run("// 2");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.received()).toEqual(["// 1", "// 2"]);
    expect(tab.saver.conflicted).toBe(false);
    expect(tab.saver.state.status).toBe("saved");
  });
});

describe("制限の待ち", () => {
  it.each([
    ["push", ["// 1", "// 2", "// 3"]],
    ["patch", ["// 3"]],
  ] as const)("%s の経路で待つ間の実行の残し方", async (route, expected) => {
    const server = fakeServer(route);
    const tab = await device(server).open();
    server.state.fate = () => "limited";
    for (const text of ["// 1", "// 2", "// 3"]) {
      tab.run(text);
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(tab.saver.state.message).toContain(
      route === "push" ? "(1200 回)" : "(360 回)"
    );
    server.state.fate = () => "ok";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(server.received()).toEqual(expected);
  });
});

describe("受け取れない中身", () => {
  it.each(["push", "patch"] as const)(
    "%s の経路で、断られた版だけを外し、後ろの版は送る",
    async (route) => {
      const server = fakeServer(route);
      const tab = await device(server).open();
      for (const text of ["// 1", "", "// 3"]) tab.run(text);
      await vi.advanceTimersByTimeAsync(2000);
      expect(server.received()).toEqual(["// 1", "// 3"]);
      expect(tab.saver.state.status).toBe("saved");
    }
  );
});

describe("タブを閉じた・落ちた後", () => {
  it("次に開いたタブが続きから順に送り、終わったら端末に残さない", async () => {
    const server = fakeServer("push");
    const { open, lanes, runs } = device(server);
    const first = await open();
    server.state.fate = () => "offline";
    for (const text of ["// 1", "// 2", "// 3"]) first.run(text);
    await vi.advanceTimersByTimeAsync(2000);
    await first.crash();

    // 開いたときもまだ切れていて、続けて書いた。
    const second = await open();
    second.run("// 4");
    await vi.advanceTimersByTimeAsync(2000);
    server.state.fate = () => "ok";
    second.saver.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.received()).toEqual(["// 1", "// 2", "// 3", "// 4"]);
    expect([lanes.size, runs.size]).toEqual([0, 0]);
  });

  it("送った直後に落ちても、開き直した後に重ならない", async () => {
    const server = fakeServer("push");
    const { open } = device(server);
    const first = await open();
    server.state.fate = () => "lost";
    first.run("// 1");
    first.run("// 2");
    await vi.advanceTimersByTimeAsync(1500);
    await first.crash();
    server.state.fate = () => "ok";
    const second = await open();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.received()).toEqual(["// 1", "// 2"]);
    expect(second.conflicts).toEqual([]);
  });

  it("使っているタブがあるうちは、2 つ目のタブがその列を送らない", async () => {
    const server = fakeServer("push");
    const { open } = device(server);
    const first = await open();
    server.state.fate = () => "offline";
    first.run("// 1");
    await vi.advanceTimersByTimeAsync(2000);
    expect((await open()).left).toBeNull();
  });
});

describe("先に進んでいた作品", () => {
  it("上書きせずに止め、合わせた後は本人が実行するまで送らない", async () => {
    const server = fakeServer("push");
    const { open } = device(server);
    const first = await open();
    server.state.fate = () => "offline";
    first.run("// 1");
    first.run("// 2");
    await vi.advanceTimersByTimeAsync(2000);
    await first.crash();
    // 別の端末が、別のファイルを足した。
    server.state.fate = () => "ok";
    server.versions.push({
      files: { ...code("// 0"), "extra.js": "// 別の端末" },
      saveId: null,
    });

    const second = await open();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(second.conflicts).toEqual(["r1"]);
    expect(server.versions).toHaveLength(2);

    const latest = server.latest();
    second.edit({ ...latest.files, ...code("// 2") });
    second.saver.rebase(latest.gist.revision, latest.files);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(server.versions).toHaveLength(2);
    // 合わせただけで閉じても、次に開いたときに勝手に送らない。
    await second.crash();
    const third = await open();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(server.versions).toHaveLength(2);

    third.run("// 3");
    await vi.advanceTimersByTimeAsync(2000);
    // 途中の版も、別の端末の変更を含んだ姿で残る。
    expect(server.versions.slice(2).map(({ files }) => files)).toEqual(
      ["// 1", "// 2", "// 3"].map((text) => ({
        ...code(text),
        "extra.js": "// 別の端末",
      }))
    );
  });
});

describe("送ってはいけない列", () => {
  it("ログインが切れていれば残したまま待ち、ログインし直した後に送る", async () => {
    const server = fakeServer("push");
    const { open, lanes } = device(server);
    const first = await open();
    server.state.loggedOut = true;
    first.run("// 1");
    await vi.advanceTimersByTimeAsync(2000);
    const { requests } = server.state;
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    // 何度送っても断られるので、勝手には送り直さない。
    expect(server.state.requests).toBe(requests);
    expect(lanes.size).toBe(1);
    await first.crash();
    server.state.loggedOut = false;
    await open();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.received()).toEqual(["// 1"]);
  });

  it("凍結した作品の列は捨て、別の作品へ移ったら前の作品へも次の作品へも送らない", async () => {
    const server = fakeServer("push");
    const { open, lanes } = device(server);
    const tab = await open();
    server.state.fate = () => "offline";
    tab.run("// 1");
    await vi.advanceTimersByTimeAsync(2000);
    tab.saver.freeze();
    await vi.advanceTimersByTimeAsync(0);
    expect(lanes.size).toBe(0);
    tab.saver.detach();
    server.state.fate = () => "ok";
    tab.saver.resume();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(server.received()).toEqual([]);
  });
});

describe("まとめて送る (#913 / ADR 0913)", () => {
  /** 5 秒おきに `count` 回実行する。 */
  async function steady(tab: { run(text: string): void }, count: number) {
    const texts = Array.from({ length: count }, (_, n) => `// ${n + 1}`);
    for (const text of texts) {
      tab.run(text);
      await vi.advanceTimersByTimeAsync(5000);
    }
    return texts;
  }

  it("1 時間 5 秒おきに実行しても、120 回ほどの要求で 720 版が順番どおりに届く", async () => {
    const server = fakeServer("push");
    const { open, lanes } = device(server);
    const tab = await open();
    const start = Date.now();
    const texts = await steady(tab, 720);
    await vi.advanceTimersByTimeAsync(MINUTE);

    expect(server.received()).toEqual(texts);
    // 最初の 1 版は溜めずに届く。
    expect(server.groups[0]).toMatchObject({ size: 1, at: start + 1500 });
    expect(server.groups.length).toBeLessThanOrEqual(122);
    // 実行が続いても、届くのを 30 秒より先へは延ばさない。
    const gaps = server.groups
      .slice(1)
      .map(({ at }, n) => at - server.groups[n]!.at);
    expect(new Set(gaps)).toEqual(new Set([30_000]));
    expect(tab.saver.state.status).toBe("saved");
    expect(lanes.size).toBe(0);
  });

  it("変更が無ければ何も送らず、間が空いた後の実行は溜めずに送る", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    tab.run("// 1");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    tab.run("// 1");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(server.state.requests).toBe(1);
    tab.run("// 2");
    await vi.advanceTimersByTimeAsync(1500);
    expect(server.received()).toEqual(["// 1", "// 2"]);
  });

  it("溜めている間は、保存していない変更として言う", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    await steady(tab, 2);
    expect(tab.saver.state.status).toBe("dirty");
    expect(tab.saver.hasUnsentChanges).toBe(true);
  });

  it("明示の保存は、溜めている版ごと急ぎですぐ送る", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    await steady(tab, 3);
    await tab.saver.saveNow();
    expect(server.received()).toEqual(["// 1", "// 2", "// 3"]);
    expect(server.groups).toMatchObject([
      { size: 1, urgent: false },
      { size: 2, urgent: true },
    ]);
    expect(tab.saver.hasUnsentChanges).toBe(false);
  });

  it("版の数と大きさの上限に届いたら、時間を待たずに分けて送る", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    tab.run("// 0a");
    await vi.advanceTimersByTimeAsync(1500);
    for (let n = 0; n < MAX_GROUP_RUNS; n += 1) tab.run(`// ${n}b`);
    await vi.advanceTimersByTimeAsync(1500);
    expect(server.groups.map(({ size }) => size)).toEqual([1, MAX_GROUP_RUNS]);

    const heavy = "x".repeat(MAX_GROUP_BYTES / 2 - 10);
    for (let n = 0; n < 3; n += 1) tab.run(`${n}${heavy}`);
    await vi.advanceTimersByTimeAsync(1500);
    expect(server.groups.map(({ size }) => size)).toEqual([
      1,
      MAX_GROUP_RUNS,
      2,
      1,
    ]);
    expect(server.received()).toHaveLength(1 + MAX_GROUP_RUNS + 3);
  });

  it("見ている人がいる間は溜めず、来た時点で溜まっている分も送る", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    await steady(tab, 3);
    expect(server.received()).toEqual(["// 1"]);
    tab.saver.setWatched(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.received()).toEqual(["// 1", "// 2", "// 3"]);
    tab.run("// 4");
    await vi.advanceTimersByTimeAsync(1500);
    expect(server.received().at(-1)).toBe("// 4");
    tab.saver.setWatched(false);
    tab.run("// 5");
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.received().at(-1)).toBe("// 4");
  });

  it("離れるときに、溜めている分をページが消えても続く要求で送る", async () => {
    const server = fakeServer("push");
    const { open, lanes } = device(server);
    const tab = await open();
    await steady(tab, 3);
    tab.saver.leave();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.received()).toEqual(["// 1", "// 2", "// 3"]);
    expect(server.groups.map(({ keepalive }) => keepalive)).toEqual([
      false,
      true,
    ]);
    expect(lanes.size).toBe(0);

    // 大きすぎる分は付けない (ブラウザに断られる)。
    tab.saver.resume();
    tab.run("x".repeat(70_000));
    tab.saver.leave();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.groups.at(-1)?.keepalive).toBe(false);
  });

  it("直接書く経路では溜めず、離れるときに送り始めない", async () => {
    const server = fakeServer("patch");
    const tab = await device(server).open();
    for (const text of ["// 1", "// 2"]) {
      tab.run(text);
      await vi.advanceTimersByTimeAsync(1500);
    }
    expect(server.groups.map(({ size }) => size)).toEqual([1, 1]);
    tab.run("// 3");
    tab.saver.leave();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(server.received()).toEqual(["// 1", "// 2"]);
  });

  it.each(["missing", "unavailable"] as const)(
    "まとめて受け取れないサーバー (%s) には、1 版ずつ溜めずに送る",
    async (batch) => {
      const server = fakeServer("push");
      server.state.batch = batch;
      const tab = await device(server).open();
      await steady(tab, 8);
      expect(server.received()).toEqual(
        [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `// ${n}`)
      );
      expect(server.groups.every(({ size }) => size === 1)).toBe(true);
      // 断られるのは 1 回だけ。
      expect(server.state.requests).toBe(9);
    }
  );

  it("応答を失った組へ後から版が足されても、重ならず続きから送る", async () => {
    const server = fakeServer("push");
    const tab = await device(server).open();
    await steady(tab, 4);
    server.state.fate = () => "lost";
    void tab.saver.settled();
    await vi.advanceTimersByTimeAsync(0);
    server.state.fate = () => "ok";
    const texts = ["// 1", "// 2", "// 3", "// 4", "// 5"];
    tab.run("// 5");
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(server.received()).toEqual(texts);
    expect(tab.conflicts).toEqual([]);
    expect(tab.saver.state.status).toBe("saved");
  });
});

describe("乱数で組んだ筋書き", () => {
  /** 同じ種から同じ列を出す (mulberry32)。 */
  function random(seed: number) {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it("何が起きても、変わった実行がすべて 1 度ずつ、実行した順に受け取られる", async () => {
    const seen = { lost: 0, crashes: 0, limited: 0, offline: 0, grouped: 0 };
    for (let seed = 1; seed <= 150; seed += 1) {
      const next = random(seed);
      const pick = <T>(items: readonly T[]) =>
        items[Math.floor(next() * items.length)]!;
      const server = fakeServer("push");
      const { open, lanes } = device(server);
      const trouble = next();
      server.state.fate = () => {
        if (next() > trouble) return "ok";
        const fate = pick(["offline", "lost", "down", "limited"] as const);
        if (fate === "lost" || fate === "limited" || fate === "offline") {
          seen[fate] += 1;
        }
        return fate;
      };
      const expected: string[] = [];
      let tab = await open();
      for (let step = 0; step < 40; step += 1) {
        const action = next();
        if (action < 0.75) {
          const text = `// ${Math.floor(next() * 4)}`;
          if ((expected.at(-1) ?? "// 0") !== text) expected.push(text);
          tab.run(text);
        } else if (action < 0.85) {
          void tab.saver.saveNow();
        } else if (action < 0.93) {
          tab.saver.leave();
          if (next() < 0.5) tab.saver.setWatched(next() < 0.5);
          tab.saver.resume();
        } else {
          seen.crashes += 1;
          await tab.crash();
          tab = await open();
        }
        await vi.advanceTimersByTimeAsync(pick([0, 100, 2000, 40_000]));
        expect(expected.slice(0, server.versions.length - 1)).toEqual(
          server.received()
        );
      }
      server.state.fate = () => "ok";
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      tab.saver.resume();
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(server.received(), `種 ${seed}`).toEqual(expected);
      expect(tab.conflicts, `種 ${seed}`).toEqual([]);
      expect(lanes.size, `種 ${seed}`).toBe(0);
      seen.grouped += server.groups.filter(({ size }) => size > 1).length;
      vi.clearAllTimers();
    }
    // 筋書きが空振りしていないか。
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(50);
  });
});
