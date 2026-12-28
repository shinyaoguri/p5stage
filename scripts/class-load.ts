/**
 * 授業の一斉アクセスをかける側 (`npm run measure:class` — #801)。
 *
 * 作品ページの同期購読は本体の `LiveClient` をそのまま動かす。繋ぎ直しの待ち時間・切れていた間の
 * 追いつき・切り替えの最中に来た版の扱いを、試験用に書き写さないため。受け口は合言葉を持つ計測専用の
 * Worker (`e2e/fixtures/classroom-worker.mjs`) だけで、ほかの応答が返ったらその場で止める。
 */

import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

/** 本体の `LiveClient` のうち、ここで使う分 (型を読むと Worker の型まで要るので書き写す)。 */
interface LiveClientClass {
  dispose(): void;
}
interface LiveClientOptions {
  readonly sketchId: string;
  readonly revision: string | null;
  applyRevision(revision: string): Promise<void>;
  onState?(state: "connecting" | "live" | "off"): void;
}

/** Cloudflare で測るときのホスト。測る間だけ置く経路で、本番・Beta・Dev の名前とは重ならない。 */
export const LOAD_HOST = "load-test.p5stage.org";

export interface Limits {
  /** 送る要求 (接続を含む) の総数。 */
  readonly requests: number;
  /** 測る時間の合計 (ミリ秒)。 */
  readonly timeMs: number;
  /** 1 つの場面で失敗してよい割合。超えたら、その先の人数へ進まない。 */
  readonly failureRate: number;
}

export const DEFAULT_LIMITS: Limits = {
  requests: 20_000,
  timeMs: 15 * 60_000,
  failureRate: 0.02,
};

/** 1 コマ 60 分を 5 秒ごとに実行し続けた作品の版の数 (ADR 0108 の想定と同じ)。 */
const LESSON_REVISIONS = 720;

/** 決めた上限に届いた。ここで試験を終える。 */
export class LoadStopped extends Error {}

/** 負荷をかけてよい宛先か。手元と、測る間だけ置く専用のホストに限る。 */
export function checkTarget(origin: string): string {
  const url = new URL(origin);
  const local = url.protocol === "http:" && url.hostname === "localhost";
  const isolated = url.protocol === "https:" && url.host === LOAD_HOST;
  if ((!local && !isolated) || url.origin !== origin) {
    throw new Error(`負荷をかけてよい宛先ではない: ${origin}`);
  }
  return url.origin;
}

/** 並べた値の q 分位 (0 < q <= 1)。値が無ければ null。 */
export function percentile(
  values: readonly number[],
  q: number
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * q) - 1]!);
}

/**
 * 失敗の理由。`fetch` は応答が返る前の失敗をどれも `fetch failed` にするので、奥にある番号まで読む
 * (繋げない・切られた・送る側の接続が足りない、で次に見る場所が違う)。
 */
export function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { code } = (error.cause ?? {}) as { code?: unknown };
  return typeof code === "string"
    ? `${error.message} (${code})`
    : error.message;
}

export interface SceneResult {
  readonly scene: string;
  readonly people: number;
  /** 測った回数。 */
  readonly samples: number;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  /** 失敗した要求と、時間内に最新版へ届かなかった人。 */
  readonly failed: number;
  /** 失敗の理由と回数。 */
  readonly reasons: Readonly<Record<string, number>>;
  readonly requests: number;
  readonly sockets: number;
  readonly d1Queries: number;
  readonly d1Rows: number;
  /** D1 が問い合わせの処理にかけた時間の合計 (ミリ秒)。 */
  readonly d1Ms: number;
  /** D1 への問い合わせ 1 件を、往復を含めて待った時間の平均 (ミリ秒)。 */
  readonly d1Wait: number | null;
  readonly r2Gets: number;
  /** 要求 1 件の時間の中央値。送る側から見た時間と、そのうち Worker の中にいた時間 (ミリ秒)。 */
  readonly requestP50: number | null;
  readonly workerP50: number | null;
  /** 送る側の Node が、予定より遅れて動いた時間の p99 (ミリ秒)。長ければ、遅いのは送る側。 */
  readonly senderLag: number;
}

interface Work {
  readonly id: string;
  readonly author: string;
  readonly revision: string;
}

interface Tally {
  requests: number;
  sockets: number;
  failed: number;
  reasons: Record<string, number>;
  d1Queries: number;
  d1Rows: number;
  d1Ms: number;
  d1Waited: number;
  r2Gets: number;
  /** 要求 1 件ごとの時間。 */
  requestMs: number[];
  workerMs: number[];
}

const emptyTally = (): Tally => ({
  requests: 0,
  sockets: 0,
  failed: 0,
  reasons: {},
  d1Queries: 0,
  d1Rows: 0,
  d1Ms: 0,
  d1Waited: 0,
  r2Gets: 0,
  requestMs: [],
  workerMs: [],
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 出したばかりの経路は、場所によって届いたり届かなかったりする。届かない間は `*.p5stage.org/*` を受ける
 * 実行環境の Worker が 404 を返す。1 回の成功では足りないので、同時に送った全部が届く回が続くまで待つ。
 */
export async function waitForRoute(
  probe: () => Promise<boolean>,
  { tries = 120, streak = 5, parallel = 10, wait = sleep } = {}
): Promise<boolean> {
  let passed = 0;
  for (let i = 0; i < tries; i++) {
    const answers = await Promise.all(
      Array.from({ length: parallel }, () => probe().catch(() => false))
    );
    passed = answers.every(Boolean) ? passed + 1 : 0;
    if (passed === streak) return true;
    await wait(1000);
  }
  return false;
}

/**
 * 用意・保存・片付けの要求を、計測用の Worker に届くまで送り直す。404 は届いていない印で (この口は合言葉が
 * 合えば 404 を返さない)、何も書かれていないので送り直してよい。ほかの失敗は送り直さない。
 */
export async function sendControl(
  send: () => Promise<Response>,
  { tries = 30, wait = sleep } = {}
): Promise<Response> {
  for (let i = 1; ; i++) {
    const response = await send();
    if (response.status !== 404 || i >= tries) return response;
    await response.arrayBuffer();
    await wait(1000);
  }
}

/** 送る要求を数え、決めた上限で止める。 */
export class Budget {
  #requests = 0;
  readonly limits: Limits;
  readonly now: () => number;
  readonly #started: number;

  constructor(limits: Limits, now: () => number = Date.now) {
    this.limits = limits;
    this.now = now;
    this.#started = now();
  }

  get requests(): number {
    return this.#requests;
  }

  /** 上限に届いていれば、その理由。 */
  get exhausted(): string | null {
    if (this.#requests >= this.limits.requests) {
      return `要求の上限 ${this.limits.requests} 件に届いた`;
    }
    return this.now() - this.#started > this.limits.timeMs
      ? "時間の上限に届いた"
      : null;
  }

  check(): void {
    if (this.exhausted !== null) throw new LoadStopped(this.exhausted);
  }

  /** 要求を 1 つ数える。上限に届いていれば送らせない。 */
  spend(): void {
    this.check();
    this.#requests++;
  }

  /** 繋ぎ直しを数える。タイマーの中から来て投げられないので、止めるのは待っている側。 */
  note(): void {
    this.#requests++;
  }
}

type LiveClientConstructor = new (
  options: LiveClientOptions
) => LiveClientClass;

async function loadLiveClient(): Promise<{
  LiveClient: LiveClientConstructor;
  revisionUrl: (sketchId: string, revision: string) => string;
}> {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport<{
    LiveClient: LiveClientConstructor;
    revisionUrl: (sketchId: string, revision: string) => string;
  }>(
    fileURLToPath(
      new URL("../apps/web/src/scripts/sketch/live-client.ts", import.meta.url)
    ),
    {
      root: fileURLToPath(new URL("..", import.meta.url)),
      configFile: false,
      logLevel: "silent",
    }
  );
  return module;
}

/** 保存から最新版に届くまで、これ以上待たない。繋ぎ直しの待ち (最長 30 秒) より長くする。 */
const SETTLE_MS = 45_000;
const REQUEST_TIMEOUT_MS = 30_000;
const LAG_STEP_MS = 10;

/** 作品ページを開いている 1 人。 */
interface Viewer {
  readonly client: LiveClientClass;
  readonly work: Work;
  live: boolean;
  /** 届いた版と、その時刻。 */
  readonly seen: Map<string, number>;
}

export interface LoadOptions {
  readonly origin: string;
  readonly key: string;
  readonly people: readonly number[];
  readonly limits: Limits;
  readonly onScene: (result: SceneResult) => void;
}

/**
 * 人数を段階的に増やしながら、授業で起きる場面を順に試す。途中で止めたときは、その理由と、そこまでの
 * 結果を返す。
 */
export async function runClassLoad(options: LoadOptions): Promise<{
  results: SceneResult[];
  stopped: string | null;
  requests: number;
  /** 応答した場所と D1 の場所、その件数。 */
  places: Record<string, number>;
}> {
  const origin = checkTarget(options.origin);
  const { LiveClient, revisionUrl } = await loadLiveClient();
  const budget = new Budget(options.limits);
  const results: SceneResult[] = [];
  let tally = emptyTally();
  const places: Record<string, number> = {};
  const lag = monitorEventLoopDelay({ resolution: LAG_STEP_MS });
  lag.enable();

  const nativeFetch = globalThis.fetch;
  const NativeSocket = globalThis.WebSocket;
  const headers = { "X-Load-Key": options.key };
  const sockets = new Set<WebSocket>();
  /** 開いている全員。途中で止まっても、繋ぎ直しを続けさせない。 */
  const open = new Set<LiveClientClass>();

  /** 計測用の Worker への要求。応答に付く D1・R2 の数を場面ごとに足す。 */
  async function call(path: string): Promise<Response> {
    budget.spend();
    const current = tally;
    current.requests++;
    const sent = performance.now();
    const response = await nativeFetch(new URL(path, origin), {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const counts = response.headers.get("x-test-reads");
    if (counts === null) {
      // 429 (上限)・5xx・計測用でない応答。続けても数が読めないので失敗に数える。
      await response.arrayBuffer();
      throw new Error(`${path}: 計測用の応答ではない (${response.status})`);
    }
    const reads = JSON.parse(counts) as {
      reads: number;
      rows: number;
      gets: number;
      ms: number;
      wait: number;
      worker: number;
      at: string;
    };
    current.requestMs.push(performance.now() - sent);
    current.workerMs.push(reads.worker);
    current.d1Waited += reads.wait;
    places[reads.at] = (places[reads.at] ?? 0) + 1;
    current.d1Queries += reads.reads;
    current.d1Rows += reads.rows;
    current.d1Ms += reads.ms;
    current.r2Gets += reads.gets;
    return response;
  }

  /** 作品の用意・保存。測る値には足さない。 */
  async function control<T>(path: string): Promise<T> {
    const response = await sendControl(() => {
      budget.spend();
      return nativeFetch(new URL(path, origin), {
        headers,
        signal: AbortSignal.timeout(120_000),
      });
    });
    if (!response.ok) {
      throw new Error(`${path}: ${response.status} ${await response.text()}`);
    }
    return (await response.json()) as T;
  }

  class CountedSocket extends NativeSocket {
    constructor(url: string | URL) {
      budget.note();
      tally.sockets++;
      // Node の WebSocket は 2 つ目の引数で追加のヘッダーを受け取る。
      super(url, { headers } as unknown as string[]);
      sockets.add(this);
      this.addEventListener("close", () => sockets.delete(this));
    }
  }

  function fail(reason: unknown): void {
    const text = reasonOf(reason);
    tally.failed++;
    tally.reasons[text] = (tally.reasons[text] ?? 0) + 1;
  }

  /** 失敗を数えて、時間を返す。 */
  async function timed(work: () => Promise<void>): Promise<number | null> {
    const start = performance.now();
    try {
      await work();
      return performance.now() - start;
    } catch (error) {
      if (error instanceof LoadStopped) throw error;
      fail(error);
      return null;
    }
  }

  function finish(
    scene: string,
    people: number,
    times: readonly (number | null)[]
  ): void {
    const ok = times.filter((time) => time !== null);
    const result: SceneResult = {
      scene,
      people,
      samples: ok.length,
      p50: percentile(ok, 0.5),
      p95: percentile(ok, 0.95),
      p99: percentile(ok, 0.99),
      failed: tally.failed,
      reasons: tally.reasons,
      requests: tally.requests,
      sockets: tally.sockets,
      d1Queries: tally.d1Queries,
      d1Rows: tally.d1Rows,
      d1Ms: Math.round(tally.d1Ms),
      d1Wait:
        tally.d1Queries === 0
          ? null
          : Math.round(tally.d1Waited / tally.d1Queries),
      r2Gets: tally.r2Gets,
      requestP50: percentile(tally.requestMs, 0.5),
      workerP50: percentile(tally.workerMs, 0.5),
      // 測る間隔そのものも値に入るので引く。
      senderLag: Math.max(
        0,
        Math.round(lag.percentile(99) / 1e6) - LAG_STEP_MS
      ),
    };
    lag.reset();
    results.push(result);
    options.onScene(result);
    tally = emptyTally();
    if (result.failed > options.limits.failureRate * times.length) {
      throw new LoadStopped(
        `${scene} (${people} 人) で ${result.failed} 件が失敗した`
      );
    }
  }

  const page = async (path: string, expected: string) => {
    const response = await call(path);
    const body = await response.text();
    if (response.status !== 200 || !body.includes(expected)) {
      throw new Error(`${path}: ${response.status}`);
    }
  };
  const pageOf = (work: Work) => `/@${work.author}/${work.id}`;

  function watch(work: Work): Viewer {
    const seen = new Map<string, number>();
    const viewer: Viewer = {
      work,
      seen,
      live: false,
      client: new LiveClient({
        sketchId: work.id,
        revision: work.revision,
        onState: (state) => {
          // コンストラクタの中からも呼ばれる。そのときは代入の前なので、後で読む側が待つ。
          queueMicrotask(() => (viewer.live = state === "live"));
        },
        async applyRevision(revision) {
          try {
            const response = await call(revisionUrl(work.id, revision));
            const body = (await response.json()) as { revision?: string };
            if (body.revision !== revision) {
              throw new Error(`版を取れない (${response.status})`);
            }
            seen.set(revision, performance.now());
          } catch (error) {
            fail(error);
            throw error;
          }
        },
      }),
    };
    open.add(viewer.client);
    return viewer;
  }

  async function until(done: () => boolean): Promise<boolean> {
    const deadline = performance.now() + SETTLE_MS;
    while (!done()) {
      budget.check();
      if (performance.now() > deadline) return false;
      await sleep(10);
    }
    return true;
  }

  /** 作品ページを開き、購読が始まるまで。 */
  async function openAll(
    works: readonly Work[],
    people: number
  ): Promise<{ viewers: Viewer[]; times: (number | null)[] }> {
    const viewers: Viewer[] = [];
    const times = await Promise.all(
      Array.from({ length: people }, async (_, i) => {
        await sleep((i / people) * 1000);
        const work = works[i % works.length]!;
        return timed(async () => {
          await page(pageOf(work), work.id);
          const viewer = watch(work);
          viewers.push(viewer);
          if (!(await until(() => viewer.live))) {
            throw new Error("購読が始まらない");
          }
        });
      })
    );
    return { viewers, times };
  }

  /** 作品を保存し、開いている全員に届くまで。届かなかった人は null。 */
  async function save(
    works: readonly Work[],
    viewers: readonly Viewer[],
    during?: () => void
  ): Promise<(number | null)[]> {
    const start = performance.now();
    const saving = Promise.all(
      works.map(async (work) => ({
        id: work.id,
        ...(await control<{ revision: string }>(
          `/__load/save?sketch=${work.id}`
        )),
      }))
    );
    during?.();
    const saved = new Map(
      (await saving).map(({ id, revision }) => [id, revision])
    );
    const at = (viewer: Viewer) => viewer.seen.get(saved.get(viewer.work.id)!);
    await until(() => viewers.every((viewer) => at(viewer) !== undefined));
    return viewers.map((viewer) => {
      const time = at(viewer);
      if (time !== undefined) return time - start;
      fail("最新版に届かない");
      return null;
    });
  }

  const closeAll = async () => {
    for (const client of open) client.dispose();
    open.clear();
    await until(() => sockets.size === 0);
  };

  // LiveClient はブラウザの `window.location`・`fetch`・`WebSocket` を使う。
  Object.assign(globalThis, {
    window: { location: { origin } },
    WebSocket: CountedSocket,
    fetch: (path: string) => call(path),
  });

  let stopped: string | null = null;
  try {
    const { works } = await control<{ works: Work[] }>(
      `/__load/seed?works=30&history=${LESSON_REVISIONS + 100}`
    );
    const [lesson] = works;
    if (lesson === undefined) throw new Error("作品を用意できなかった");
    const latest = async (work: Work): Promise<Work> => {
      const response = await call(`/api/sketches/${work.id}/head`);
      const { revision } = (await response.json()) as { revision: string };
      return { ...work, revision };
    };
    // 測る前に 1 度ずつ開き、起動したばかりの Worker の遅さを分ける。
    await page("/explore", "/LoadSketch");
    await page(pageOf(lesson), lesson.id);
    tally = emptyTally();

    for (const people of options.people) {
      finish(
        "一覧へ一斉に入る",
        people,
        await Promise.all(
          Array.from({ length: people }, async (_, i) => {
            await sleep((i / people) * 1000);
            return timed(() => page("/explore", "/LoadSketch"));
          })
        )
      );

      const same = await openAll([await latest(lesson)], people);
      finish("同じ作品を開く", people, same.times);
      const saves: (number | null)[] = [];
      for (let i = 0; i < 3; i++)
        saves.push(...(await save([lesson], same.viewers)));
      finish("同じ作品の保存が届く", people, saves);
      finish(
        "保存中に半分が切れて戻る",
        people,
        await save([lesson], same.viewers, () => {
          [...sockets].forEach((socket, i) => {
            if (i % 2 === 0) socket.close();
          });
        })
      );
      await closeAll();

      const spread = await openAll(
        await Promise.all(works.map(latest)),
        people
      );
      finish("30 作品に分かれて開く", people, spread.times);
      finish(
        "30 作品が同時に保存される",
        people,
        await save(works, spread.viewers)
      );
      await closeAll();

      finish(
        "履歴を書き始めまで遡る",
        people,
        await Promise.all(
          Array.from({ length: people }, () =>
            timed(async () => {
              // 1 コマぶん (720 版) を、シークバーと同じ 100 版ずつで書き始めまで戻る。
              let before = lesson.revision;
              for (let seen = 0; seen < LESSON_REVISIONS; seen += 100) {
                const response = await call(
                  `/api/sketches/${lesson.id}/revisions?before=${before}&limit=100`
                );
                if (response.status !== 200) {
                  await response.arrayBuffer();
                  throw new Error(`履歴を取れない (${response.status})`);
                }
                const { revisions = [] } = (await response.json()) as {
                  revisions?: { revision: string }[];
                };
                const last = revisions.at(-1);
                if (revisions.length !== 100 || last === undefined)
                  throw new Error("履歴が足りない");
                before = last.revision;
              }
            })
          )
        )
      );
    }
  } catch (error) {
    if (!(error instanceof LoadStopped)) throw error;
    stopped = error.message;
  } finally {
    lag.disable();
    for (const client of open) client.dispose();
    Object.assign(globalThis, { fetch: nativeFetch, WebSocket: NativeSocket });
    Reflect.deleteProperty(globalThis, "window");
  }
  return { results, stopped, requests: budget.requests, places };
}
