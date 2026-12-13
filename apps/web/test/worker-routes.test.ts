import { readFileSync } from "node:fs";

import { parseConfigFileTextToJson } from "typescript";
import { expect, it } from "vitest";

type Route = { pattern: string; custom_domain?: boolean; zone_name?: string };

function routes(app: string): Route[] {
  const path = new URL(`../../${app}/wrangler.jsonc`, import.meta.url);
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
