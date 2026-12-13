/**
 * 既定のスケッチが読む p5.js の CDN (`P5_CDN_URL`) が生きているか (#787)。
 *
 * 通常の E2E は外部の名前解決を塞ぎ、CDN の名前だけを偽 CDN (`fake-cdn/server.ts`) へ振り向けて
 * npm の p5 で答える。CDN に届かない環境でも描画まで確かめられる代わりに、**CDN の URL や配信が
 * 壊れても通常の E2E は気付かない**。それをここで別に確かめる。
 *
 * この spec だけは専用の project (`p5-cdn`、playwright.config.ts) で、振り向けも名前解決の遮断も
 * 無しに回る。CDN に届かないときに落ちるのはこの 2 件だけで、名前で原因が分かる。
 *
 * - 配る中身が npm の p5 とバイト単位で同じこと。偽 CDN が本物と同じものを返している裏付けになる
 * - ブラウザが既定のスケッチを開くと、実物の CDN から p5 を読んで描くこと (実行オリジンの CSP・
 *   CORS を含めた通し)
 */

import { expect, test } from "@playwright/test";

import { hasSketchCanvas, openEditor } from "./helpers";
import { P5_CDN_URL, P5_VERSION, readP5Script } from "./p5";

test.describe("p5.js の CDN", () => {
  test("CDN の p5.js は npm の同じ版とバイト単位で同じ", async ({
    request,
  }) => {
    const response = await request.get(P5_CDN_URL);

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/javascript/);
    expect((await response.body()).equals(readP5Script())).toBe(true);
  });

  test("既定のスケッチは CDN から p5.js を読んで描く", async ({ page }) => {
    const p5Request = page.waitForEvent(
      "request",
      (request) => request.url() === P5_CDN_URL
    );

    await openEditor(page);

    // 届かなかったときは、待ちのタイムアウトではなく通信のエラー (名前解決の失敗など) を出す。
    const request = await p5Request;
    const response = await request.response();
    expect(
      response?.status(),
      `CDN から p5.js を取れない: ${request.failure()?.errorText ?? "応答なし"}`
    ).toBe(200);
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);
    const versions = await Promise.all(
      page
        .frames()
        .filter((frame) => frame.url() === "about:srcdoc")
        .map((frame) =>
          frame
            .evaluate(
              () =>
                (window as unknown as { p5?: { VERSION: string } }).p5?.VERSION
            )
            .catch(() => undefined)
        )
    );
    expect(versions).toContain(P5_VERSION);
  });
});
