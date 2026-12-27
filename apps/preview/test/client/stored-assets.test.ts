/** 上演の前に素材を手元へ揃える (#835)。 */

import { afterEach, expect, it, vi } from "vitest";

import { storeAssets } from "../../client/src/stored-assets";

const CAT = "https://assets.example/cat.png";
const DOG = "https://assets.example/dog.png";

afterEach(() => vi.unstubAllGlobals());

it("読めた素材は手元の URL に替え、読めなかった素材は配信元のまま数える", async () => {
  vi.stubGlobal("fetch", (url: string) =>
    url === CAT
      ? Promise.resolve(new Response("cat"))
      : Promise.reject(new TypeError("Failed to fetch"))
  );
  const stored = await storeAssets({ "cat.png": CAT, "dog.png": DOG });
  expect(stored.missing).toBe(1);
  expect(stored.urls["dog.png"]).toBe(DOG);
  expect(stored.urls["cat.png"]).toMatch(/^blob:/);
  expect(await stored.blobs.get("cat.png")!.text()).toBe("cat");
  stored.release();
});

it("404 の本文を素材にしない", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response("Not Found", { status: 404 }))
  );
  const stored = await storeAssets({ "cat.png": CAT });
  expect(stored).toMatchObject({ missing: 1, urls: { "cat.png": CAT } });
});

it("答えが返らなければ、上限で待つのをやめる", async () => {
  vi.stubGlobal(
    "fetch",
    (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("abort")));
      })
  );
  const stored = await storeAssets({ "cat.png": CAT }, 10);
  expect(stored.missing).toBe(1);
});
