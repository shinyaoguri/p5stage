/**
 * GitHub 起因の失敗を HTTP に移す対応表。
 *
 * 見るのはレート制限のときの `Retry-After` (#705)。クライアントはこれを読んで、
 * 明けるまで保存を送らない。
 */

import { describe, expect, it, vi } from "vitest";

import { GistError } from "../src/lib/github/gist";
import { fromGistError } from "../src/lib/github/gist-http";

// `http/api.ts` がセッションの読み取りのために読み込む。ここでは使わない。
vi.mock("cloudflare:workers", () => ({ env: {} }));

describe("fromGistError", () => {
  it("レート制限は 429 で、待つ秒数を Retry-After で伝える", async () => {
    const response = fromGistError(new GistError("rate_limit", "制限中", 90));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("90");
    // 共有キャッシュに載せない (ほかの失敗と同じ)。
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: "github_rate_limit",
      message: "制限中",
    });
  });

  it("ほかの失敗には Retry-After を付けない", () => {
    for (const kind of ["auth", "rejected", "api", "network"] as const) {
      const response = fromGistError(new GistError(kind, kind));
      expect(response.headers.has("Retry-After")).toBe(false);
    }
  });
});
