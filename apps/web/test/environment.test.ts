import { expect, it } from "vitest";
import { environmentOrigins } from "@p5stage/shared";
import { blockUnreleasedRequest } from "../src/lib/http/environment";
import { verifyRequestOrigin } from "../src/lib/http/origin-guard";
import { sanitizeReturnTo } from "../src/lib/session/return-to";

const beta = {
  ...environmentOrigins("beta"),
  P5STAGE_ENVIRONMENT: "beta",
  GITHUB_CLIENT_ID: "test-beta",
  GITHUB_CLIENT_SECRET: "dummy",
  PUBLIC_STATS_ORIGIN: "",
  PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
};
const web = "https://beta.p5stage.org";
const callback = web + "/api/auth/callback";
const blocked = (url: string, overrides = {}) =>
  blockUnreleasedRequest(new Request(url), { ...beta, ...overrides });

it("設定が揃った自環境の本体でだけ OAuth を始めて戻れる", () => {
  expect(blocked(callback)).toBeNull();
  expect(
    blockUnreleasedRequest(
      new Request(web + "/api/auth/logout", { method: "POST" }),
      beta
    )
  ).toBeNull();
  expect(blocked(web + "/api/auth/logout")?.status).toBe(404);
  expect(blocked(web + "/api/auth/login")).toBeNull();
  for (const change of [
    { P5STAGE_ENVIRONMENT: "dev" },
    { P5STAGE_ENVIRONMENT: undefined },
    { P5STAGE_ENVIRONMENT: "unknown" },
    { PUBLIC_WEB_ORIGIN: undefined },
    { PUBLIC_STATS_ORIGIN: "https://stats.p5stage.org" },
    { PUBLIC_ASSETS_ORIGIN: "https://assets.p5stage.org" },
    { PUBLIC_PREVIEW_ORIGIN: "https://preview-dev.p5stage.org" },
    { GITHUB_CLIENT_SECRET: "" },
    // 以前の名前だけがあっても動かない (ADR 1214)。
    { GITHUB_CLIENT_SECRET: undefined, BETA_GITHUB_CLIENT_SECRET: "dummy" },
    { GITHUB_CLIENT_ID: "UNPROVISIONED_BETA" },
  ])
    expect(blocked(callback, change)?.status).toBe(503);
});

it("別環境と、本体以外での認証、直接の配信・API を閉じておく", () => {
  for (const url of [
    "https://p5stage.org/api/auth/callback",
    "https://dev.p5stage.org/api/auth/callback",
    "https://cast-beta.p5stage.org/api/auth/login",
    "https://assets-beta.p5stage.org/a/file",
    "https://unknown.p5stage.org/",
    web + "/api/sketches",
    web + "/a/file",
    web + "/",
  ]) {
    const denial = blocked(url);
    expect(denial?.status).toBe(404);
    expect(denial?.headers.get("Cache-Control")).toBe("no-store");
  }
  const cast = beta.PUBLIC_CAST_ORIGIN;
  expect(cast).toBe("https://cast-beta.p5stage.org");
  expect(
    verifyRequestOrigin(
      new Request(web, {
        headers: { Origin: cast, "Sec-Fetch-Site": "same-site" },
      }),
      web,
      [cast]
    ).ok
  ).toBe(true);
  expect(sanitizeReturnTo(cast + "/edit", [cast])).toBe(cast + "/edit");
  for (const origin of [
    "https://dev.p5stage.org",
    "https://cast.p5stage.org",
    "https://cast-dev.p5stage.org",
    "https://cast.beta.p5stage.org",
    "https://p5stage.org",
  ]) {
    expect(
      verifyRequestOrigin(
        new Request(web, { headers: { Origin: origin } }),
        web,
        [cast]
      ).ok
    ).toBe(false);
    expect(sanitizeReturnTo(origin + "/edit", [cast])).toBeNull();
  }
});

it("本番の3ホストとローカル開発を保ち、未知のホストで本体を返さない", () => {
  const prod = environmentOrigins("production");
  for (const origin of [
    prod.PUBLIC_WEB_ORIGIN,
    prod.PUBLIC_CAST_ORIGIN,
    prod.PUBLIC_ASSETS_ORIGIN,
  ]) {
    expect(blockUnreleasedRequest(new Request(origin), prod)).toBeNull();
  }
  for (const url of [
    web,
    "https://www.p5stage.org",
    "https://dev.p5stage.org",
    "https://preview.p5stage.org",
  ]) {
    expect(blockUnreleasedRequest(new Request(url), prod)?.status).toBe(404);
  }
  expect(
    blockUnreleasedRequest(new Request("http://localhost:4321/edit"), {
      PUBLIC_WEB_ORIGIN: "http://localhost:4321",
    })
  ).toBeNull();
});

it.each(["production", "dev"] as const)(
  "%s の Worker は、別環境の素材と Cast のホストに答えず、配信元の取り違えでは動かない",
  (name) => {
    const values =
      name === "production"
        ? environmentOrigins(name)
        : {
            ...environmentOrigins(name),
            P5STAGE_ENVIRONMENT: name,
            GITHUB_CLIENT_ID: "test-dev",
            DEV_GITHUB_CLIENT_SECRET: "dummy",
            PUBLIC_STATS_ORIGIN: "",
            PUBLIC_CF_WEB_ANALYTICS_TOKEN: "",
          };
    for (const target of ["production", "dev", "beta"] as const) {
      const origins = environmentOrigins(target);
      for (const key of [
        "PUBLIC_ASSETS_ORIGIN",
        "PUBLIC_CAST_ORIGIN",
      ] as const) {
        const request = new Request(origins[key] + "/a/0123/x.png");
        expect(
          blockUnreleasedRequest(request, values)?.status,
          origins[key]
        ).toBe(target === name ? undefined : 404);
        // 自分のホスト宛てでも、設定が別環境を指していれば何も配らない。
        expect(
          blockUnreleasedRequest(new Request(values.PUBLIC_WEB_ORIGIN), {
            ...values,
            [key]: origins[key],
          })?.status,
          origins[key]
        ).toBe(target === name ? undefined : 503);
      }
    }
  }
);
