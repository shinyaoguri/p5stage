import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cachedData,
  cachedFile,
  invalidateFiles,
  together,
} from "../src/lib/http/read-cache";

const { env } = vi.hoisted(() => ({
  env: {} as { P5STAGE_ENVIRONMENT?: string },
}));
vi.mock("cloudflare:workers", () => ({ env }));

/** 本番の Worker には P5STAGE_ENVIRONMENT が無い。 */
function runAs(name: "production" | "beta" | "dev"): void {
  if (name === "production") delete env.P5STAGE_ENVIRONMENT;
  else env.P5STAGE_ENVIRONMENT = name;
}
beforeEach(() => runAs("production"));

function memory() {
  const data = new Map<string, Response>();
  return {
    data,
    match: vi.fn(async (key: Request) => data.get(key.url)?.clone()),
    put: vi.fn(async (key: Request, value: Response) => {
      data.set(key.url, value.clone());
    }),
  };
}
describe("公開データの共有", () => {
  it("同じキーに 500 件が重なっても取得は一度で、失効後は再取得", async () => {
    const cache = memory();
    const load = vi.fn(async () => [{ title: "sample" }]);
    const read = () => cachedData("latest", load, 60, cache);
    const results = await Promise.all(Array.from({ length: 500 }, read));
    expect(results.every((x) => x[0]?.title === "sample")).toBe(true);
    await read();
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.put.mock.calls[0]?.[1].headers.get("Cache-Control")).toBe(
      "public, max-age=60"
    );
    cache.data.clear();
    await read();
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("取得の失敗や欠損は残さず、キャッシュ障害時は取得元へ戻る", async () => {
    const cache = memory();
    const read = (load: () => Promise<string | null>) =>
      cachedData("revision/1", load, 86400, cache);
    await expect(
      read(async () => {
        throw new Error("offline");
      })
    ).rejects.toThrow("offline");
    expect(await read(async () => null)).toBeNull();
    expect(cache.put).not.toHaveBeenCalled();
    cache.match.mockRejectedValue(new Error("cache"));
    cache.put.mockRejectedValue(new Error("cache"));
    expect(await read(async () => "good")).toBe("good");
  });
  it("素材は全体のGETだけを保存。範囲、条件付き、欠損は元の応答を保つ", async () => {
    const cache = memory();
    const read = (headers: HeadersInit = {}, status = 200) =>
      cachedFile(
        new Request("https://assets.example/a/file", { headers }),
        "blobs/file",
        async () =>
          new Response("content", {
            status,
            headers: { "Cache-Control": "public, max-age=31536000, immutable" },
          }),
        vi.fn(),
        cache
      );
    expect((await read({}, 404)).status).toBe(404);
    expect(cache.put).not.toHaveBeenCalled();
    const first = await read();
    expect(await first.text()).toBe("content");
    expect(cache.put.mock.calls[0]?.[1].headers.get("Cache-Control")).toBe(
      "public, max-age=60"
    );
    expect((await read()).headers.get("Cache-Control")).toContain("immutable");
    expect((await read({ Range: "bytes=0-1" }, 206)).status).toBe(206);
    await read({ "If-None-Match": "test" });
    expect(cache.match).toHaveBeenCalledTimes(6);
    expect(cache.put).toHaveBeenCalledTimes(1);
    await invalidateFiles(cache);
    expect((await read({}, 404)).status).toBe(404);
  });
});

// 3 つの環境の Worker は同じゾーンで動く。拠点のキャッシュが共有されても混ざらない (#1232)。
describe("環境ごとの分離", () => {
  const names = ["production", "beta", "dev"] as const;

  it("同じキーでも、ほかの環境が置いた値を読まない", async () => {
    const cache = memory();
    const read = (name: (typeof names)[number]) => {
      runAs(name);
      return cachedData("popular-tags", async () => name, 60, cache);
    };
    for (const name of names) expect(await read(name)).toBe(name);
    // 2 周目は、それぞれが自分の値をキャッシュから読む。
    for (const name of names) expect(await read(name)).toBe(name);
    expect(cache.put).toHaveBeenCalledTimes(names.length);
  });

  it("画像と素材も分かれ、世代の更新はほかの環境に及ばない", async () => {
    const cache = memory();
    const load = vi.fn(async (name: string) => new Response(name));
    const read = async (name: (typeof names)[number]) => {
      runAs(name);
      const response = await cachedFile(
        new Request("https://assets.example/a/file"),
        "blobs/file",
        () => load(name),
        vi.fn(),
        cache
      );
      return response.text();
    };
    for (const name of names) expect(await read(name)).toBe(name);
    expect(load).toHaveBeenCalledTimes(3);

    runAs("dev");
    await invalidateFiles(cache);
    await read("production");
    await read("beta");
    expect(load).toHaveBeenCalledTimes(3);
    await read("dev");
    expect(load).toHaveBeenCalledTimes(4);
  });
});

it("同時の取得だけをまとめ、終わった値はライブの次の要求に残さない", async () => {
  const load = vi.fn(async () => 42);
  const read = () => together("live", load);
  await Promise.all([read(), read()]);
  expect(load).toHaveBeenCalledTimes(1);
  await read();
  expect(load).toHaveBeenCalledTimes(2);
});
it("先頭の切断で処理が止まっても後続の要求を解放する", async () => {
  vi.useFakeTimers();
  try {
    let release!: () => void;
    const first = together(
      "cancel",
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const second = together("cancel", async () => 42);
    await vi.advanceTimersByTimeAsync(3001);
    expect(await second).toBe(42);
    release();
    await first;
  } finally {
    vi.useRealTimers();
  }
});
