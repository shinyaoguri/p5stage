import { expect, test } from "@playwright/test";
import { Agent, get } from "node:http";
import { FAKE_VIEWER } from "./fake-github/viewer";
import { WEB_ORIGIN, ASSETS_ORIGIN } from "./origins";
import {
  login,
  openEditor,
  saveAgain,
  saveNewSketch,
  startLive,
  typeIntoEditor,
} from "./helpers";

/**
 * 1 作品の購読の上限と、超えたときの close code。`lib/live/presence.ts`・`message.ts` の値と組
 * (Worker の型に頼るファイルなので、ここからは読まない)。
 */
const MAX_SUBSCRIBERS = 1000;
const LIVE_BUSY_CODE = 4001;

const id = "E2EPublicSketch0";
const rev = "e2e1111111111111111111111111111111111111";
const path = "/@e2e-author/" + id;
const pages = [
  id,
  "E2EAssetSketch01",
  "E2EForeignSkt001",
  "E2EForeignAst001",
].map((s) => "/@e2e-author/" + s);
const image = ASSETS_ORIGIN + "/t/" + id + "/" + rev + ".png";
const asset =
  ASSETS_ORIGIN +
  "/a/7c12c1f9323964065d6b659ec1fe67544707644bf1ce287b9b1c195250adfdfe/cat.png";
const revision = "/api/sketches/" + id + "/revisions/" + rev;
type Counts = {
  reads: number;
  rows: number;
  tags: number;
  gets: number;
  ms: number;
};

function read(url: URL, agent: Agent, bot = false) {
  return new Promise<{
    status: number | undefined;
    body: Buffer;
    counts: Counts;
  }>((resolve, reject) => {
    if (!["localhost", "127.0.0.1"].includes(url.hostname))
      throw new Error("local only");
    get(
      url,
      {
        agent,
        signal: AbortSignal.timeout(30000),
        headers: { "User-Agent": bot ? "GPTBot/1.2" : "Mozilla/5.0" },
      },
      (r) => {
        const chunks: Buffer[] = [];
        r.on("data", (chunk: Buffer) => chunks.push(chunk));
        r.on("error", reject);
        r.on("end", () => {
          try {
            if (!r.headers["x-test-reads"])
              throw new Error("計測用 Worker 以外の応答 " + r.statusCode);
            resolve({
              status: r.statusCode,
              body: Buffer.concat(chunks),
              counts: JSON.parse(String(r.headers["x-test-reads"])) as Counts,
            });
          } catch (e) {
            reject(e);
          }
        });
      }
    ).on("error", reject);
  });
}

// localhost の TCP 接続待ち行列とアプリの処理を分ける。各人の接続を先に作り、同時に送信する。
async function burst(
  name: string,
  paths: string[],
  n: number,
  bots = 0,
  connect = false
) {
  const times: number[] = [];
  const total: Counts = { reads: 0, rows: 0, tags: 0, gets: 0, ms: 0 };
  const agents = Array.from(
    { length: n + bots },
    () => new Agent({ keepAlive: true })
  );
  try {
    const origin = new URL(paths[0]!, WEB_ORIGIN);
    for (let i = 0; !connect && i < agents.length; i += 50) {
      await Promise.all(
        agents
          .slice(i, i + 50)
          .map((a) => read(new URL("/robots.txt", origin), a))
      );
    }
    const started = performance.now();
    await Promise.all(
      agents.map(async (agent, i) => {
        // 接続開始を含める場合は 500 人を 1 秒以内に入室させる。
        if (connect) await new Promise((resolve) => setTimeout(resolve, i * 2));
        const bot = i >= n;
        const url = new URL(paths[i % paths.length]!, WEB_ORIGIN);
        url.searchParams.set("utm_source", String(i));
        const start = performance.now();
        const r = await read(url, agent, bot);
        const { body, counts } = r;
        if (bot) {
          expect(r.status).toBe(403);
          expect(counts).toMatchObject({
            reads: 0,
            rows: 0,
            tags: 0,
            gets: 0,
            ms: 0,
          });
          return;
        }
        times.push(performance.now() - start);
        expect(r.status, url.pathname).toBe(200);
        expect(body.byteLength).toBeGreaterThan(0);
        if (url.pathname.startsWith("/@"))
          expect(new TextDecoder().decode(body)).toContain("sketch.js");
        if (url.pathname === revision)
          expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({
            revision: rev,
          });
        for (const k of Object.keys(total) as (keyof Counts)[])
          total[k] += counts[k];
      })
    );
    times.sort((a, b) => a - b);
    const pct = (q: number) => Math.ceil(times[Math.ceil(n * q) - 1]!);
    console.log(
      JSON.stringify({
        name,
        n,
        bots,
        elapsed: Math.ceil(performance.now() - started),
        p50: pct(0.5),
        p95: pct(0.95),
        p99: pct(0.99),
        ...total,
      })
    );
    return total;
  } finally {
    for (const agent of agents) agent.destroy();
  }
}

test("授業の一斉閲覧と学習用の巡回", async () => {
  test.skip(process.env.CLASSROOM !== "1", "隔離した計測用 Worker のみ");
  test.setTimeout(240000);
  const coldList = await burst(
    "first",
    ["/", "/explore", "/tags/e2e-tag"],
    500
  );
  const coldSketch = await burst("first-sketch", [path], 500);
  expect(coldList.tags).toBeLessThan(10);
  expect(coldSketch.gets).toBeLessThan(10);
  await burst("first-assets", [image, asset], 50);
  for (const n of [50, 100, 500]) {
    const list = await burst("list", ["/", "/explore", "/tags/e2e-tag"], n);
    const same = await burst("same", [path], n, Math.ceil(n / 10));
    await burst("several", pages, n);
    const update = await burst("revision", [revision], n);
    const files = await burst("assets", [image, asset], n);
    expect(list.tags).toBe(0);
    expect(same.gets + update.gets + files.gets).toBe(0);
  }
  await burst("entry", ["/", path, "/explore"], 500, 0, true);
});

// ブラウザの 10 コンテキストで別々の 50 購読を持つ。表示・描画自体は live.spec.ts で検証。
test("授業中の一斉更新を 500 購読すべてで取得できる", async ({
  page,
  browser,
}) => {
  test.skip(process.env.CLASSROOM !== "1", "偽 GitHub とローカルの DO 専用");
  test.setTimeout(180000);
  const probe = await page.request.get("/robots.txt");
  expect(probe.headers()["x-test-reads"]).toBeDefined();
  await openEditor(page);
  await login(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(120,120); background(20); }"
  );
  const sketch = await saveNewSketch(page, "Classroom", "public");
  await startLive(page);
  const head = await page.request.get("/api/sketches/" + sketch + "/head");
  const { revision: initial } = (await head.json()) as { revision: string };
  expect(initial).toMatch(/^[a-f0-9]{40}$/);
  const contexts = [];
  const subscriptions = [];
  try {
    for (let i = 0; i < 10; i++) {
      const context = await browser.newContext();
      contexts.push(context);
      const viewer = await context.newPage();
      await viewer.goto(WEB_ORIGIN + "/terms", {
        waitUntil: "domcontentloaded",
      });
      subscriptions.push(
        await viewer.evaluateHandle(
          async ({ id, initial, origin }) => {
            const updates: Promise<{ at: number; gets: number }>[] = [];
            await Promise.all(
              Array.from(
                { length: 50 },
                () =>
                  new Promise<void>((resolve, reject) => {
                    const socket = new WebSocket(
                      location.origin.replace(/^http/, "ws") +
                        "/api/sketches/" +
                        id +
                        "/live"
                    );
                    socket.onerror = () => reject(new Error("connect failed"));
                    socket.onopen = () => resolve();
                    updates.push(
                      new Promise((done, fail) => {
                        socket.onclose = () => fail(new Error("disconnected"));
                        socket.onmessage = (event) => {
                          const msg = JSON.parse(String(event.data)) as {
                            type: string;
                            revision: string;
                          };
                          // ライブ開始の通知が接続と前後しても、保存前の版は更新として数えない。
                          if (
                            msg.type !== "revision" ||
                            msg.revision === initial
                          )
                            return;
                          // 偽 GitHub の版 ID だけを受け取り、試験用本体のパスに限定する。
                          if (
                            typeof msg.revision !== "string" ||
                            !/^[a-f0-9]{40}$/.test(msg.revision)
                          )
                            return fail(new Error("invalid revision ID"));
                          const target = new URL(origin);
                          target.pathname =
                            "/api/sketches/" +
                            id +
                            "/revisions/" +
                            msg.revision;
                          fetch(target, {
                            mode: "same-origin",
                            redirect: "error",
                          })
                            .then(async (response) => {
                              const data = (await response.json()) as {
                                revision: string;
                                files: Record<string, string>;
                              };
                              if (
                                !response.ok ||
                                data.revision !== msg.revision ||
                                !data.files["sketch.js"]?.includes(
                                  "background(234)"
                                )
                              )
                                throw new Error(
                                  "update missing: " + response.status
                                );
                              done({
                                at: Date.now(),
                                gets: (
                                  JSON.parse(
                                    String(response.headers.get("X-Test-Reads"))
                                  ) as Counts
                                ).gets,
                              });
                            })
                            .catch(fail);
                        };
                      })
                    );
                  })
              )
            );
            return { updates };
          },
          { id: sketch, initial, origin: WEB_ORIGIN }
        )
      );
    }
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(120,120); background(234); }"
    );
    const start = Date.now();
    await saveAgain(page);
    const results = (
      await Promise.all(
        subscriptions.map((s) =>
          s.evaluate(({ updates }) => Promise.all(updates))
        )
      )
    ).flat();
    expect(results).toHaveLength(500);
    const times = results.map((x) => x.at - start).sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        name: "live",
        n: times.length,
        p50: times[249],
        p95: times[474],
        p99: times[494],
        gets: results.reduce((n, x) => n + x.gets, 0),
      })
    );
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
});

/** 作品ページと同じ購読を 1 本つなぐ。断られたら close code を、つながったら null を返す。 */
function subscribe(sketch: string, sockets: WebSocket[]) {
  return new Promise<number | null>((resolve, reject) => {
    const socket = new WebSocket(
      WEB_ORIGIN.replace(/^http/, "ws") + "/api/sketches/" + sketch + "/live",
      // Node の WebSocket は 2 つ目の引数で追加のヘッダーを受け取る。
      { headers: { Origin: WEB_ORIGIN } } as unknown as string[]
    );
    sockets.push(socket);
    socket.onerror = () => reject(new Error("connect failed"));
    socket.onclose = (event) => resolve(event.code);
    // つないだ直後の最初の知らせまで待つ。断られるときは知らせの前に閉じられる。
    socket.onmessage = () => resolve(null);
  });
}

test("購読が上限まで埋まっても、作者は配信でき、作品は普通に開ける", async ({
  page,
  browser,
}) => {
  test.skip(process.env.CLASSROOM !== "1", "偽 GitHub とローカルの DO 専用");
  // 手元の workerd は、前のテストの接続が残る間、断った閉じを届けるまでに 2 分ほどかかる。
  test.setTimeout(420000);
  await openEditor(page);
  await login(page);
  await typeIntoEditor(
    page,
    "function setup(){ createCanvas(120,120); background(20); }"
  );
  const sketch = await saveNewSketch(page, "Full class", "public");
  const sockets: WebSocket[] = [];
  try {
    for (let i = 0; i < MAX_SUBSCRIBERS; i += 50) {
      const codes = await Promise.all(
        Array.from({ length: 50 }, () => subscribe(sketch, sockets))
      );
      expect(codes.filter((code) => code !== null)).toEqual([]);
    }
    expect(await subscribe(sketch, sockets)).toBe(LIVE_BUSY_CODE);

    // 作者の枠は別に数えるので、閲覧者で埋まった後でもライブを始められる。
    await startLive(page);

    // 断られた人にも作品は見える。繋ぎ直しは続けない。
    const context = await browser.newContext();
    const viewer = await context.newPage();
    const url = "/@" + FAKE_VIEWER.login + "/" + sketch;
    const response = await viewer.goto(WEB_ORIGIN + url);
    expect(response?.status()).toBe(200);
    await expect(viewer.locator("[data-live-state]").first()).toHaveAttribute(
      "data-live-state",
      "off"
    );
    await expect(viewer.locator("iframe").first()).toBeVisible();

    // 保存した版は、つながっている 1,000 人の全員に届く。
    const updates = sockets.slice(0, MAX_SUBSCRIBERS).map(
      (socket) =>
        new Promise<string>((resolve, reject) => {
          socket.onclose = () => reject(new Error("disconnected"));
          socket.onmessage = (event) => {
            const message = JSON.parse(String(event.data)) as {
              type: string;
              revision?: string;
            };
            if (message.type === "revision") resolve(message.revision!);
          };
        })
    );
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(120,120); background(99); }"
    );
    await saveAgain(page);
    expect(new Set(await Promise.all(updates)).size).toBe(1);
    await context.close();
  } finally {
    for (const socket of sockets) socket.close();
  }
});
