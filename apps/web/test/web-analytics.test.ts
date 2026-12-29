/**
 * 運営用の Web Analytics を読み込むかの判定 (#828 / ADR 0126 決定 1・2・8)。
 *
 * サーバは `/` と `/explore` のクエリの無い表示で、トークンとポリシーの版があるときだけ準備する。
 * ブラウザは、クエリ・フラグメント・許可外の参照元があれば読み込まない。
 */

import { describe, expect, it } from "vitest";

import {
  webAnalyticsAllowed,
  webAnalyticsBeaconConfig,
  webAnalyticsPageToken,
  webAnalyticsReferrerAllowed,
  webAnalyticsToken,
} from "../src/lib/analytics/web-analytics";

const WEB = "https://p5stage.org";
const TOKEN = "0123456789abcdef0123456789abcdef";
const VERSION = "2027-01-15";

function pageToken(
  path: string,
  overrides: Partial<{
    token: string | undefined;
    privacyVersion: string | null;
  }> = {}
) {
  return webAnalyticsPageToken({
    url: new URL(path, WEB),
    token: TOKEN,
    privacyVersion: VERSION,
    ...overrides,
  });
}

describe("webAnalyticsToken", () => {
  it("形の合うトークンだけを通す", () => {
    expect(webAnalyticsToken(` ${TOKEN} `)).toBe(TOKEN);
    expect(webAnalyticsToken("e2e-web-analytics-token")).toBe(
      "e2e-web-analytics-token"
    );
  });

  it("空・未設定・属性や JSON を壊す文字は読み込まない", () => {
    expect(webAnalyticsToken(undefined)).toBeNull();
    expect(webAnalyticsToken("")).toBeNull();
    expect(webAnalyticsToken("   ")).toBeNull();
    expect(webAnalyticsToken('abc"def"123')).toBeNull();
    expect(webAnalyticsToken("abc def 1234")).toBeNull();
    expect(webAnalyticsToken("short")).toBeNull();
  });
});

describe("webAnalyticsPageToken", () => {
  it("/ と /explore のクエリの無い表示でだけトークンを返す", () => {
    expect(pageToken("/")).toBe(TOKEN);
    expect(pageToken("/explore")).toBe(TOKEN);
  });

  it("ほかのページには載せない", () => {
    for (const path of [
      "/explore/",
      "/explore/studios",
      "/search",
      "/edit",
      "/@someone",
      "/@someone/AbCdEf0123456789",
      "/studios/abc/join/secret",
      "/terms",
      "/privacy",
      "/admin",
      "/likes",
      "/following",
    ]) {
      expect(pageToken(path), path).toBeNull();
    }
  });

  it("クエリが付いていれば載せない", () => {
    expect(pageToken("/?auth=denied")).toBeNull();
    expect(pageToken("/explore?sort=live")).toBeNull();
    expect(pageToken("/explore?before=abc")).toBeNull();
  });

  it("ポリシーの版が null の間・トークンが空のときは載せない", () => {
    expect(pageToken("/", { privacyVersion: null })).toBeNull();
    expect(pageToken("/", { token: "" })).toBeNull();
    expect(pageToken("/", { token: undefined })).toBeNull();
  });
});

describe("webAnalyticsReferrerAllowed", () => {
  const page = new URL("/explore", WEB);
  const allowed = (referrer: string) =>
    webAnalyticsReferrerAllowed(referrer, page);

  it("参照元が空なら読み込む", () => {
    expect(allowed("")).toBe(true);
  });

  it("同じオリジンは対象のパスだけ", () => {
    expect(allowed(`${WEB}/`)).toBe(true);
    expect(allowed(`${WEB}/explore`)).toBe(true);
    expect(allowed(`${WEB}/studios/abc/join/secret`)).toBe(false);
    expect(allowed(`${WEB}/@someone/AbCdEf0123456789`)).toBe(false);
    expect(allowed(`${WEB}/@someone`)).toBe(false);
    expect(allowed(`${WEB}/search`)).toBe(false);
    expect(allowed(`${WEB}/explore/studios`)).toBe(false);
  });

  it("クエリ・フラグメント付きの参照元は外す", () => {
    expect(allowed(`${WEB}/?auth=denied`)).toBe(false);
    expect(allowed(`${WEB}/explore?sort=live`)).toBe(false);
    expect(allowed(`${WEB}/#top`)).toBe(false);
    expect(allowed(`${WEB}/?`)).toBe(false);
    expect(allowed("https://example.com/?q=p5stage")).toBe(false);
  });

  it("本体の下のホスト (作品の実行オリジン・cast など) からは読み込まない", () => {
    expect(allowed("https://s-0123abcd.p5stage.org/")).toBe(false);
    expect(allowed("https://cast.p5stage.org/")).toBe(false);
    expect(allowed("http://p5stage.org/")).toBe(false);
  });

  it("外のサイトはオリジンだけのときに限る", () => {
    expect(allowed("https://www.google.com/")).toBe(true);
    expect(allowed("https://example.com/blog/my-post")).toBe(false);
    expect(allowed("https://user:pass@example.com/")).toBe(false);
    expect(allowed("not a url")).toBe(false);
  });
});

describe("webAnalyticsAllowed", () => {
  it("日本語の画面の / と /explore も同じページとして扱う", () => {
    const allowed = (href: string, referrer: string) =>
      webAnalyticsAllowed({ href: WEB + href, referrer });
    expect(allowed("/ja/", `${WEB}/explore`)).toBe(true);
    expect(allowed("/ja/explore", `${WEB}/ja/`)).toBe(true);
    expect(allowed("/ja/search", "")).toBe(false);
    expect(allowed("/ja/", `${WEB}/ja/search`)).toBe(false);
  });

  it("対象のパスをクエリ・フラグメント無しで、許した参照元から開いたときだけ", () => {
    expect(webAnalyticsAllowed({ href: `${WEB}/`, referrer: "" })).toBe(true);
    expect(
      webAnalyticsAllowed({ href: `${WEB}/explore`, referrer: `${WEB}/` })
    ).toBe(true);
  });

  it("フラグメント・クエリ・対象外のパスでは読み込まない", () => {
    expect(webAnalyticsAllowed({ href: `${WEB}/#main`, referrer: "" })).toBe(
      false
    );
    expect(webAnalyticsAllowed({ href: `${WEB}/#`, referrer: "" })).toBe(false);
    expect(webAnalyticsAllowed({ href: `${WEB}/?`, referrer: "" })).toBe(false);
    expect(
      webAnalyticsAllowed({ href: `${WEB}/explore?sort=live`, referrer: "" })
    ).toBe(false);
    expect(webAnalyticsAllowed({ href: `${WEB}/search`, referrer: "" })).toBe(
      false
    );
    expect(webAnalyticsAllowed({ href: "garbage", referrer: "" })).toBe(false);
  });

  it("招待・限定公開の作品から移ってきたときは読み込まない", () => {
    expect(
      webAnalyticsAllowed({
        href: `${WEB}/`,
        referrer: `${WEB}/studios/abc/join/secret`,
      })
    ).toBe(false);
    expect(
      webAnalyticsAllowed({
        href: `${WEB}/`,
        referrer: `${WEB}/@someone/UnlistedSketch01`,
      })
    ).toBe(false);
  });
});

describe("webAnalyticsBeaconConfig", () => {
  it("履歴の書き換えを追わない設定にする", () => {
    expect(JSON.parse(webAnalyticsBeaconConfig(TOKEN))).toEqual({
      token: TOKEN,
      spa: false,
    });
  });
});
