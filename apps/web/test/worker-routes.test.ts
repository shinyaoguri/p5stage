import { readFileSync } from "node:fs";

import { parseConfigFileTextToJson } from "typescript";
import { expect, it } from "vitest";

type Route = { pattern: string; custom_domain?: boolean; zone_name?: string };

function routes(app: string, suffix = ""): Route[] {
  const path = new URL(`../../${app}/wrangler${suffix}.jsonc`, import.meta.url);
  const { config, error } = parseConfigFileTextToJson(
    path.pathname,
    readFileSync(path, "utf8")
  );
  if (error) throw new Error(String(error.messageText));
  return config.routes;
}

const web = routes("web");
const preview = routes("preview");

// Custom Domain だけでは preview の *.p5stage.org/* に先に拾われる (#788)。
it.each(["assets.p5stage.org", "cast.p5stage.org"])(
  "%s は DNS と証明書を維持し、個別の Route で web に届ける",
  (host) => {
    expect(web).toContainEqual({ pattern: host, custom_domain: true });
    expect(web).toContainEqual({
      pattern: `${host}/*`,
      zone_name: "p5stage.org",
    });
  }
);

it("共有・作品別・cast 用のランナーは preview に残す", () => {
  expect(preview).toContainEqual({
    pattern: "preview.p5stage.org",
    custom_domain: true,
  });
  const wildcard = { pattern: "*.p5stage.org/*", zone_name: "p5stage.org" };
  expect(preview).toContainEqual(wildcard);
  expect(web).not.toContainEqual(wildcard);
});

// この構成で使う完全一致と先頭 * の Route について、競合する全環境のうち
// 最も具体的なものを調べる。Custom Domain は Route に先行しない (#788)。
it("1階層の固定名・動的な実行先はそれぞれの Worker に届く", () => {
  const targets = ["production", "dev", "beta"] as const;
  const rules = targets.flatMap((target) =>
    ["web", "preview"].flatMap((app) =>
      routes(app, target === "production" ? "" : "." + target)
        .filter((r) => r.zone_name === "p5stage.org")
        .map((r) => ({ host: r.pattern.replace(/\/\*$/, ""), target, app }))
    )
  );
  const key = "xj4bnp4pahh6uqkbidpf3lrcem";
  for (const target of targets) {
    const suffix = target === "production" ? "" : "-" + target;
    for (const [app, labels] of [
      [
        "web",
        [
          "assets" + suffix,
          "cast" + suffix,
          ...(target === "production" ? [] : [target]),
        ],
      ],
      [
        "preview",
        ["preview" + suffix, "s-" + key + suffix, "c-" + key + suffix],
      ],
    ] as const) {
      for (const label of labels) {
        const host = label + ".p5stage.org";
        const matches = rules
          .filter((r) =>
            r.host.startsWith("*")
              ? host.endsWith(r.host.slice(1))
              : host === r.host
          )
          .sort((a, b) => b.host.length - a.host.length);
        expect(matches[0], host).toMatchObject({ target, app });
        expect(matches[0]?.host.length).not.toBe(matches[1]?.host.length);
      }
    }
  }
});
