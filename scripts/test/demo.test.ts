import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { blockUnreleasedRequest } from "../../apps/web/src/lib/http/environment.ts";
import { DEMO_SLOTS, demoWorkerName } from "../../packages/shared/src/demo.ts";
import {
  checkOrigins,
  environmentOrigins,
} from "../../packages/shared/src/environment.ts";
import { demoConfig, firewallRule, oauthAppUrl } from "../demo.ts";
import { readConfig, readEnvironments } from "../environments.ts";

const demo = readConfig("web/wrangler.demo.jsonc");

describe("デモの設定", () => {
  it("本番・Beta・Dev のデータ・経路・定期実行・secret を持たない", () => {
    expect(Object.keys(demo).sort()).toEqual([
      "$schema",
      "assets",
      "compatibility_date",
      "compatibility_flags",
      "durable_objects",
      "limits",
      "main",
      "migrations",
      "name",
      "observability",
      "preview_urls",
      "ratelimits",
      "vars",
      "workers_dev",
    ]);
    expect(demo.workers_dev).toBe(false);
    expect(demo.preview_urls).toBe(false);
    for (const { script_name } of (
      demo.durable_objects as { bindings: { script_name?: string }[] }
    ).bindings)
      expect(script_name).toBeUndefined();
  });

  it("本体の設定に足した頻度の上限と Durable Object が、デモにもある", () => {
    const { dev } = readEnvironments();
    const limits = (config: typeof demo) =>
      config.ratelimits.map(({ name, simple }) => ({ name, simple }));
    expect(limits(demo)).toEqual(limits(dev.web));
    const names = (config: typeof demo) =>
      (config.durable_objects as { bindings: { name: string }[] }).bindings.map(
        ({ name }) => name
      );
    expect(names(demo)).toEqual([...names(dev.web), "DEMO_STORE"]);
    expect(demo.compatibility_date).toBe(dev.web.compatibility_date);
    expect(demo.compatibility_flags).toEqual(dev.web.compatibility_flags);
  });

  it("頻度の上限の数を、ほかの環境や入口と共有しない", () => {
    const { production, beta, dev } = readEnvironments();
    const others = [
      production.web,
      beta.web,
      dev.web,
      readConfig("demo-gate/wrangler.jsonc"),
    ].flatMap((config) => config.ratelimits.map((one) => one.namespace_id));
    for (const { namespace_id } of demo.ratelimits)
      expect(others).not.toContain(namespace_id);
  });

  it("PR の番号から、場所と接続先が決まる", () => {
    const { name, vars } = demoConfig(demo, 1607);
    expect(name).toBe("p5stage-demo-7");
    expect(vars.PUBLIC_WEB_ORIGIN).toBe("https://pr1607-demo.p5stage.org");
    expect(checkOrigins(vars, "web")).toBe("local");
    expect(() => demoConfig(demo, 0)).toThrow();
    expect(() => demoConfig(readEnvironments().production.web, 1607)).toThrow();
  });

  it("接続先が 1 つでも違えば、本体は動かない", () => {
    const { vars } = demoConfig(demo, 1607);
    const ask = (values: Record<string, unknown>, host: string) =>
      blockUnreleasedRequest(new Request(`https://${host}/`), values)?.status;
    expect(ask(vars, "pr1607-demo.p5stage.org")).toBeUndefined();
    expect(ask(vars, "pr1608-demo.p5stage.org")).toBe(404);
    for (const key of Object.keys(environmentOrigins("pr1607-demo")))
      expect(
        ask(
          {
            ...vars,
            [key]: environmentOrigins("production").PUBLIC_WEB_ORIGIN,
          },
          "pr1607-demo.p5stage.org"
        ),
        key
      ).toBe(503);
  });
});

it("入口がつなぐ場所は、割り当ての決まりと同じ", () => {
  expect(readConfig("demo-gate/wrangler.jsonc").services).toEqual(
    Array.from({ length: DEMO_SLOTS }, (_, slot) => ({
      binding: `SLOT_${slot}`,
      service: demoWorkerName(slot),
    }))
  );
});

it("ファイアウォールの規則は、通行証の印・ログイン・素材・preflight だけを残して断る", () => {
  expect(firewallRule("0123")).toBe(
    'ends_with(http.host, "-demo.p5stage.org")' +
      ' and not http.cookie contains "__Secure-p5stage-demo=0123."' +
      ' and http.request.method ne "OPTIONS"' +
      ' and not http.request.uri.path in {"/_demo/login" "/_demo/callback"}' +
      ' and not (starts_with(http.host, "assets-") and starts_with(http.request.uri.path, "/a/"))'
  );
});

it("OAuth アプリの登録画面に、入口が受ける戻り先を入れて開く", () => {
  expect(
    new URL(oauthAppUrl).searchParams.get("oauth_application[callback_url]")
  ).toBe("https://login-demo.p5stage.org/_demo/callback");
});

it("配信は所有者の PR だけで動き、資格情報は配信のステップにしか渡さない", () => {
  const workflow = parse(
    readFileSync(
      new URL("../../.github/workflows/demo.yml", import.meta.url),
      "utf8"
    )
  );
  // `pull_request_target` にすると、fork の PR にも資格情報が渡る。
  expect(Object.keys(workflow.on)).toEqual(["pull_request"]);
  expect(workflow.permissions).toEqual({ contents: "read" });
  const { demo: job } = workflow.jobs;
  expect(Object.keys(workflow.jobs)).toEqual(["demo"]);
  for (const condition of [
    "vars.DEMO_ENABLED == 'true'",
    "github.event.pull_request.head.repo.full_name == github.repository",
    "github.event.pull_request.user.login == github.repository_owner",
    "github.actor != 'dependabot[bot]'",
  ])
    expect(job.if).toContain(condition);
  const holders = job.steps.filter((step: unknown) =>
    JSON.stringify(step).includes("secrets.")
  );
  expect(holders.map((step: { run: string }) => step.run)).toEqual([
    'node scripts/demo.ts deploy "$PR_NUMBER"',
  ]);
  expect(JSON.stringify(workflow).match(/secrets\.\w+/g)).toEqual([
    "secrets.DEMO_ACCOUNT_ID",
    "secrets.DEMO_CLOUDFLARE_API_TOKEN",
  ]);
});
