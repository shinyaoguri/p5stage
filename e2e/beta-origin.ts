/**
 * 手元のサーバを、Beta のオリジンの画面として開く (#1235)。
 *
 * 画面が Beta かどうかは、開いているオリジンで決まる。Beta のホストへの要求を手元のサーバへ中継し、
 * 手元のログインの cookie を載せる。**サーバは手元の設定のままなので、Beta の API が断ることは確かめて
 * いない** (`apps/web/test/beta-writes.test.ts` が見る)。本物の Beta と本番へは何も送らない。
 */

import { expect, type Locator, type Page } from "@playwright/test";

import { BETA_OPEN } from "../apps/web/src/lib/release/beta-open";
import { WEB_ORIGIN } from "./origins";

export const BETA_ORIGIN = "https://beta.p5stage.org";
export const PRODUCTION_ORIGIN = "https://p5stage.org";

/** Beta への案内のリンク。開放するまでは出さない (#1604)。 */
export async function expectBetaLink(
  link: Locator,
  href: string
): Promise<void> {
  if (BETA_OPEN) await expect(link).toHaveAttribute("href", href);
  else await expect(link).toHaveCount(0);
}

/**
 * `writes` には、Beta の画面から来た書き込みが `<メソッド> <パス>` で溜まる。`close()` の後は、閉じた
 * Beta の `/edit` を出す (転送と API の拒否は `apps/web/test/beta-closed.test.ts` が見る)。
 *
 * 初めての案内 (#1236) は、`notice` を渡したときだけ出す。ほかの試験では画面を覆ってしまうため。
 */
export async function serveAsBeta(
  page: Page,
  { notice = false }: { readonly notice?: boolean } = {}
): Promise<{ readonly writes: string[]; readonly close: () => void }> {
  let closed = false;
  const writes: string[] = [];
  const context = page.context();
  if (!notice)
    await context.addInitScript((origin) => {
      if (location.origin === origin)
        localStorage.setItem("p5stage:beta-notice", "1");
    }, BETA_ORIGIN);
  await context.route(`${BETA_ORIGIN}/**`, async (route) => {
    const request = route.request();
    const { pathname: asked, search } = new URL(request.url());
    const pathname = closed && asked === "/edit" ? "/beta-closed" : asked;
    if (!["GET", "HEAD"].includes(request.method()))
      writes.push(`${request.method()} ${pathname}`);
    try {
      const type = request.headers()["content-type"];
      const response = await page.request.fetch(
        WEB_ORIGIN + pathname + search,
        {
          method: request.method(),
          headers: {
            ...(type === undefined ? {} : { "Content-Type": type }),
            Origin: WEB_ORIGIN,
          },
          data: request.postDataBuffer() ?? undefined,
          maxRedirects: 0,
        }
      );
      await route.fulfill({ response });
    } catch {
      // 画面が要求を中断したか、試験が先に終わった。
      await route.abort().catch(() => undefined);
    }
  });
  await context.route(`${PRODUCTION_ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>本番</title>" })
  );
  return { writes, close: () => void (closed = true) };
}
