import { environmentOrigins } from "@p5stage/shared";
import { expect, it, vi } from "vitest";
import preview from "../src/index";

const key = "xj4bnp4pahh6uqkbidpf3lrcem";
const environments = ["production", "dev", "beta"] as const;

it.each(environments)(
  "%s のランナーは自環境の本体か Cast にだけ埋め込みと通信を許す",
  async (name) => {
    const origins = environmentOrigins(name);
    const fetch = vi.fn(
      async () =>
        new Response("__P5STAGE_WEB_ORIGIN__", {
          headers: { "Content-Type": "text/html" },
        })
    );
    const vars = {
      ...origins,
      P5STAGE_ENVIRONMENT: name === "production" ? undefined : name,
      ASSETS: { fetch },
    };
    const serve = (host: string, changes = {}) =>
      preview.fetch(new Request("https://" + host + "/runner/"), {
        ...vars,
        ...changes,
      } as unknown as Env);
    for (const target of environments) {
      const suffix =
        (target === "production" ? "" : "-" + target) + ".p5stage.org";
      for (const [label, parent] of [
        ["preview", origins.PUBLIC_WEB_ORIGIN],
        ["s-" + key, origins.PUBLIC_WEB_ORIGIN],
        ["c-" + key, origins.PUBLIC_CAST_ORIGIN],
      ] as const) {
        const host = label + suffix;
        const res = await serve(host);
        if (target !== name) {
          expect(res.status, host).toBe(404);
          continue;
        }
        expect(res.status, host).toBe(200);
        expect(res.headers.get("Content-Security-Policy")).toBe(
          "frame-ancestors " + parent
        );
        expect(await res.text()).toBe(parent);
      }
    }
    expect(fetch).toHaveBeenCalledTimes(3);
    const tail = (name === "production" ? "" : "-" + name) + ".p5stage.org";
    for (const host of [
      "other.workers.dev",
      "preview" + tail + ":8443",
      "assets" + tail,
      "cast" + tail,
      "s-short" + tail,
      "c-" + key + "0" + tail,
      "preview." + name + ".p5stage.org",
      "s-" + key + "." + name + ".p5stage.org",
      "other.preview" + tail,
      "preview" + tail + ".example",
    ])
      expect((await serve(host)).status, host).toBe(404);
    expect(
      (
        await serve("preview" + tail, {
          PUBLIC_WEB_ORIGIN: "https://invalid.example",
        })
      ).status
    ).toBe(404);
    expect(fetch).toHaveBeenCalledTimes(3);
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
