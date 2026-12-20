import { environmentOrigins } from "@p5stage/shared";
import { expect, it, vi } from "vitest";
import preview from "../src/index";

it.each(["dev", "beta"] as const)(
  "%s の実行先は同じ環境の本体か Cast にだけ埋め込める",
  async (name) => {
    const origins = environmentOrigins(name);
    const fetch = vi.fn(async () => new Response("runner"));
    const vars = { ...origins, P5STAGE_ENVIRONMENT: name, ASSETS: { fetch } };
    const serve = (host: string, changes = {}) =>
      preview.fetch(new Request("https://" + host + "/runner/"), {
        ...vars,
        ...changes,
      } as unknown as Env);
    const key = "xj4bnp4pahh6uqkbidpf3lrcem";
    const suffix = name + ".p5stage.org";
    for (const host of [
      "preview.p5stage.org",
      "preview." + (name === "dev" ? "beta" : "dev") + ".p5stage.org",
      "other.workers.dev",
      "preview." + suffix + ":8443",
      "assets." + suffix,
      "s-" + key + ".p5stage.org",
    ]) {
      expect((await serve(host)).status).toBe(404);
    }
    expect(
      (
        await serve("preview." + suffix, {
          PUBLIC_WEB_ORIGIN: "https://p5stage.org",
        })
      ).status
    ).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    for (const [host, parent] of [
      ["preview", origins.PUBLIC_WEB_ORIGIN],
      ["s-" + key, origins.PUBLIC_WEB_ORIGIN],
      ["c-" + key, origins.PUBLIC_CAST_ORIGIN],
    ]) {
      const res = await serve(host + "." + suffix);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Security-Policy")).toContain(
        "frame-ancestors " + parent
      );
    }
  }
);

it("既存の PR 用 URL は同じ PR とアカウントの対だけを通す", async () => {
  const web = "https://pr-123-p5stage-web.example.workers.dev";
  const env = {
    ...environmentOrigins("production"),
    PUBLIC_WEB_ORIGIN: web,
    ASSETS: { fetch: async () => new Response("runner") },
  } as unknown as Env;
  const serve = (alias: string) =>
    preview.fetch(new Request("https://" + alias + "/runner/"), env);
  expect(
    (await serve("pr-123-p5stage-preview.example.workers.dev")).status
  ).toBe(200);
  expect(
    (await serve("pr-456-p5stage-preview.example.workers.dev")).status
  ).toBe(404);
  expect((await serve("pr-123-p5stage-preview.other.workers.dev")).status).toBe(
    404
  );
});
