/**
 * Gist の消失の確定 (ADR 0026)。
 *
 * 消えたと確定した作品は凍結され、二度と戻らない。**1 回の 404 で凍らせない**ことが
 * この関数の約束で、緩むと GitHub 側の一時的な揺れで作品が編集できなくなる。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { GistError } from "../src/lib/github/gist";
import { confirmGistGone, isGistNotFound } from "../src/lib/github/gist-gone";

const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));
afterEach(() => delete env.P5STAGE_ENVIRONMENT);

const notFound = () => Promise.reject(new GistError("not_found", "404"));

describe("confirmGistGone", () => {
  it("確かめ直しでも 404 なら消えたと確定する", async () => {
    await expect(confirmGistGone(notFound)).resolves.toBe(true);
  });

  it("確かめ直しで読めたら確定しない (一時的な 404 だった)", async () => {
    await expect(confirmGistGone(() => Promise.resolve({}))).resolves.toBe(
      false
    );
  });

  it("確かめ直しが 404 以外で失敗したら確定しない", async () => {
    for (const kind of ["rate_limit", "auth", "api", "network"] as const) {
      await expect(
        confirmGistGone(() => Promise.reject(new GistError(kind, kind)))
      ).resolves.toBe(false);
    }
    await expect(
      confirmGistGone(() => Promise.reject(new Error("boom")))
    ).resolves.toBe(false);
  });

  it("Beta では、404 が続いても確定しない (#1235)", async () => {
    env.P5STAGE_ENVIRONMENT = "beta";
    const recheck = vi.fn(notFound);
    await expect(confirmGistGone(recheck)).resolves.toBe(false);
    expect(recheck).not.toHaveBeenCalled();
  });

  it("Dev では、本番と同じく確定する", async () => {
    env.P5STAGE_ENVIRONMENT = "dev";
    await expect(confirmGistGone(notFound)).resolves.toBe(true);
  });
});

describe("isGistNotFound", () => {
  it("404 の GistError だけを検出する", () => {
    expect(isGistNotFound(new GistError("not_found", ""))).toBe(true);
    expect(isGistNotFound(new GistError("api", ""))).toBe(false);
    expect(isGistNotFound(new Error(""))).toBe(false);
  });
});
