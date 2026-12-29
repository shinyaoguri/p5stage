/**
 * 外形監視 (shinyaoguri/p5stage-status) の今の設定を、E2E で立てたサイトに当てる (#1302 / ADR 0050)。
 *
 * 監視は本番の URL・応答の形・本文の文字列で障害を判定する。こちらでそれを変えると、開けているのに
 * 障害と記録される (トップの目印を消した #1222 で実際に起きた)。設定の写しは持たず、監視が使うものを
 * そのまま読む。落ちたら、テストではなく下の HOWTO の手順で直す。
 *
 * 設定の置き場は `P5STAGE_STATUS_DIR` で渡す (CI は checkout する)。手元で渡さなければ飛ばす。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "@playwright/test";
import { parse } from "yaml";

import {
  ASSETS_ORIGIN,
  CAST_ORIGIN,
  CAST_RUN_ORIGIN_TEMPLATE,
  PREVIEW_ORIGIN,
  SKETCH_ORIGIN_TEMPLATE,
  WEB_ORIGIN,
} from "./origins";

const HOWTO =
  "外形監視の設定と食い違っています。このままでは、本番に出た後に障害と誤って記録されます。" +
  "docs/operations.md の「外形監視と食い違う変更をする」の順に直してください";

const STATUS_DIR = process.env.P5STAGE_STATUS_DIR;

/** 監視が見るのは本番なので、本番の段階で答えさせる。出していない機能の応答は、ほかの環境と違う (#1168)。 */
const PRODUCTION = {
  "X-Test-Environment": "production",
  "X-Test-English": "production",
};

interface Site {
  name: string;
  url: string;
  expectedStatusCodes?: number[];
  __dangerous__body_down_if_text_missing?: string;
}

const ORIGINS: Record<string, string> = {
  "https://p5stage.org": WEB_ORIGIN,
  "https://preview.p5stage.org": PREVIEW_ORIGIN,
  "https://assets.p5stage.org": ASSETS_ORIGIN,
  "https://cast.p5stage.org": CAST_ORIGIN,
};

/** 本番の URL と、本文に埋まっている本番のオリジンを、E2E のものに置き換える。 */
function toLocal(text: string): string {
  return text.replace(/https:\/\/(?:[\w-]+\.)*p5stage\.org/g, (origin) => {
    const run = /^https:\/\/([sc])-([a-z0-9]{26})\.p5stage\.org$/.exec(origin);
    if (run) {
      const [, kind, key = ""] = run;
      return (
        kind === "s" ? SKETCH_ORIGIN_TEMPLATE : CAST_RUN_ORIGIN_TEMPLATE
      ).replace("{key}", key);
    }
    const local = ORIGINS[origin];
    if (!local) throw new Error(`E2E に対応するオリジンが無い: ${origin}`);
    return local;
  });
}

/** p5stage 自身の監視先。GitHub や CDN は、こちらの変更では壊れないので見ない。 */
function ownSites(dir: string): Site[] {
  const config = parse(readFileSync(join(dir, ".upptimerc.yml"), "utf8")) as {
    sites: Site[];
  };
  return config.sites.filter(({ url }) =>
    /(^|\.)p5stage\.org$/.test(new URL(url).hostname)
  );
}

test("CI では監視の設定を必ず読む", () => {
  test.skip(
    !process.env.CI,
    "手元では P5STAGE_STATUS_DIR を渡したときだけ見る"
  );
  expect(STATUS_DIR).toBeTruthy();
});

if (STATUS_DIR) {
  const sites = ownSites(STATUS_DIR);

  test("監視の設定に p5stage の監視先がある", () => {
    expect(sites.map(({ url }) => url)).toContain("https://p5stage.org/");
  });

  for (const site of sites) {
    test(`監視が正常と判定する: ${site.name}`, async () => {
      const response = await fetch(toLocal(site.url), {
        headers: PRODUCTION,
      });
      expect(site.expectedStatusCodes ?? [200], HOWTO).toContain(
        response.status
      );
      const marker = site.__dangerous__body_down_if_text_missing;
      if (marker) {
        const body = await response.text();
        expect(
          body.includes(toLocal(marker)),
          `${site.url} の本文に ${marker} が無い。${HOWTO}`
        ).toBe(true);
      }
    });
  }

  test("監視の詳しい確認 (http-check.mjs) がすべて通る", async () => {
    const { inspect } = (await import(
      pathToFileURL(join(STATUS_DIR, "scripts/http-check.mjs")).href
    )) as {
      inspect: (
        get: (url: string, init: RequestInit) => Promise<Response>
      ) => Promise<{ failed: string[]; unknown: string[] }>;
    };
    const result = await inspect((url, init) => {
      const headers = new Headers(init.headers);
      for (const [name, value] of Object.entries(PRODUCTION))
        headers.set(name, value);
      return fetch(toLocal(url), { ...init, headers });
    });
    expect(result, HOWTO).toEqual({ failed: [], unknown: [] });
  });
}
