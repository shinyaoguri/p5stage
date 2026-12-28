/**
 * Cast の上演 (#1213) を E2E から動かす道具。試験 (`cast-performance.spec.ts`) と画面の証跡
 * (`screenshots/cast.ts`) が使う。
 */

import { expect, type Page, type Request } from "@playwright/test";
import sharp from "sharp";

import type { StageScene } from "../apps/web/src/lib/stages/model";

import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";

const INDEX_HTML =
  '<!doctype html><html><body style="margin:0"><script src="sketch.js"></script></body></html>';

/** 窓いっぱいを 1 色で塗り続ける作品。 */
export const paint = (color: string): string => `
const canvas = document.createElement("canvas");
canvas.width = innerWidth;
canvas.height = innerHeight;
canvas.style.display = "block";
document.body.append(canvas);
const context = canvas.getContext("2d");
const draw = () => {
  context.fillStyle = "${color}";
  context.fillRect(0, 0, canvas.width, canvas.height);
  requestAnimationFrame(draw);
};
draw();
`;

/** ログイン中の人の作品を API で作り、作者以外にも見える版にする。返り値は作品の ID。 */
export async function createWork(
  page: Page,
  title: string,
  visibility: "public" | "unlisted",
  code: string,
  files: Readonly<Record<string, string>> = {}
): Promise<string> {
  const headers = { Origin: WEB_ORIGIN };
  const created = await page.request.post(`${WEB_ORIGIN}/api/sketches`, {
    headers,
    data: { title, visibility },
  });
  expect(created.status()).toBe(201);
  const { id } = ((await created.json()) as { sketch: { id: string } }).sketch;
  const saved = await page.request.put(
    `${WEB_ORIGIN}/api/sketches/${id}/files`,
    {
      headers,
      data: {
        files: { "index.html": INDEX_HTML, "sketch.js": code, ...files },
      },
    }
  );
  expect(saved.status()).toBe(200);
  const sealed = await page.request.post(
    `${WEB_ORIGIN}/api/sketches/${id}/seal`,
    { headers }
  );
  expect(sealed.status()).toBe(204);
  return id;
}

/** エディタの保存と同じ要求。編集の途中の版になり、作者以外には見せない。 */
export async function saveWork(
  page: Page,
  id: string,
  code: string
): Promise<void> {
  const url = `${WEB_ORIGIN}/api/sketches/${id}/files`;
  const { gist } = (await (await page.request.get(url)).json()) as {
    gist: { revision: string };
  };
  const saved = await page.request.put(url, {
    headers: { Origin: WEB_ORIGIN },
    data: {
      baseRevision: gist.revision,
      files: { "index.html": INDEX_HTML, "sketch.js": code },
    },
  });
  expect(saved.status()).toBe(200);
}

/** ログイン中の人の限定公開のステージを API で作る。返り値はステージの ID。 */
export async function createStage(
  page: Page,
  name: string,
  scene: StageScene
): Promise<string> {
  const created = await page.request.post(`${WEB_ORIGIN}/api/stages`, {
    headers: { Origin: WEB_ORIGIN },
    data: { name, visibility: "unlisted", scene },
  });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { id: string }).id;
}

/**
 * Cast の画面から本体の API への要求に、本体のセッションを載せて中継する。
 *
 * 本番の `cast.p5stage.org` は本体と同じサイトなので cookie が載るが、手元の `cast.localhost` は
 * `localhost` と別のサイトに扱われて載らない (`cast.spec.ts` の冒頭)。cookie のほかは、ブラウザが
 * 本番で送る形のまま本物の API に送る。**本番で cookie が載ること自体は、ここでは確かめていない。**
 *
 * `before` は送る直前に呼ばれる。待たせる・段階を変えるヘッダーを足すのに使う。
 */
export async function relayCastApi(
  page: Page,
  before: (request: Request) => Promise<Record<string, string> | void> = () =>
    Promise.resolve()
): Promise<void> {
  // 手元の同期 (#1422) の WebSocket も、同じ理由で cookie を載せて中継する。
  await page.routeWebSocket(
    /\/api\/cast\/works\/[^/]+\/follow$/,
    async (socket) => {
      const cookies = await page.context().cookies(WEB_ORIGIN);
      const upstream = new WebSocket(socket.url(), {
        headers: {
          Cookie: cookies
            .map(({ name, value }) => `${name}=${value}`)
            .join("; "),
          Origin: CAST_ORIGIN,
          "Sec-Fetch-Site": "same-site",
        },
      } as unknown as string[]);
      upstream.addEventListener("message", ({ data }) =>
        socket.send(String(data))
      );
      upstream.addEventListener("close", () => void socket.close());
      socket.onMessage((message) => {
        if (upstream.readyState === WebSocket.OPEN)
          upstream.send(String(message));
      });
      socket.onClose(() => upstream.close());
    }
  );
  await page.route(`${WEB_ORIGIN}/api/**`, async (route) => {
    const request = route.request();
    try {
      const extra = await before(request);
      const type = request.headers()["content-type"];
      const response = await page.request.fetch(request.url(), {
        method: request.method(),
        headers: {
          ...(type === undefined ? {} : { "Content-Type": type }),
          Origin: CAST_ORIGIN,
          "Sec-Fetch-Site": "same-site",
          ...extra,
        },
        data: request.postDataBuffer() ?? undefined,
        maxRedirects: 0,
      });
      await route.fulfill({ response });
    } catch {
      // 画面が要求を中断した (終了・差し替え) か、試験が先に終わった。
      await route.abort().catch(() => undefined);
    }
  });
}

/** ステージと、そこに保存してある形を読み終え、マッピングを触れるようになるまで待つ (#1557)。 */
export const fitsReady = (page: Page): Promise<void> =>
  expect(page.locator("[data-fits][inert]")).toHaveCount(0);

/** Cast の操作画面を開き、ログインが確かめられ、マッピングを触れるようになるまで待つ。 */
export async function openConsole(page: Page, stage?: string): Promise<void> {
  await page.goto(
    `${CAST_ORIGIN}/${stage === undefined ? "" : `?stage=${stage}`}`
  );
  await expect(page.locator("#cast-session")).toContainText(
    "ログインしています"
  );
  await fitsReady(page);
}

/** 作品を ID で選ぶ。 */
export async function selectWork(
  page: Page,
  id: string,
  button = "選ぶ"
): Promise<void> {
  await page.locator("#cast-work").fill(id);
  await page.getByRole("button", { name: button, exact: true }).click();
}

/** 選んである作品を映し、開いた出力窓を返す。 */
export async function startInNewOutput(page: Page): Promise<Page> {
  const popup = page.waitForEvent("popup");
  await page.locator('[data-control="start"]').click();
  return popup;
}

/** 左端の列から、作品・マッピング・出力・確認のパネルを開く。開いていれば何もしない。 */
export async function openPanel(
  page: Page,
  panel: "works" | "mapping" | "output" | "check"
): Promise<void> {
  const toggle = page.locator(`[data-panel-toggle="${panel}"]`);
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
}

/** マッピングの合わせ方を、投影面に配る形か、四隅を手で置く形にする。 */
export const mapBy = (page: Page, way: "surface" | "hand"): Promise<void> =>
  page.locator(`[data-way="${way}"]`).click();

/** 面の一覧の行。畳んだ立体の中の面は、立体を開いてから見える。 */
export const surfaceRow = (page: Page, name: string) =>
  page
    .locator('[data-surface="list"] .cast-row')
    .filter({ has: page.getByRole("button", { name, exact: true }) });

/** 面の一覧で面を選ぶ。 */
export const pickSurface = (page: Page, name: string): Promise<void> =>
  surfaceRow(page, name).locator('[data-row="name"]').click();

/** 名前・保存した形・作品の大きさを直す欄を開く。 */
export async function openMappingSettings(page: Page): Promise<void> {
  const settings = page.locator('[data-map="settings"]');
  if ((await settings.getAttribute("aria-expanded")) !== "true")
    await settings.click();
}

/** 窓の中の位置。幅と高さを 1 とした割合。 */
export type Spot = readonly [x: number, y: number];

/**
 * 窓に実際に出ている色。
 *
 * `page.screenshot()` は中の文書すべてに準備を頼むので、作品が止まらなくなると返らない。ブラウザが
 * 合成した絵を直に受け取る。
 */
export async function shownColors(
  page: Page,
  spots: readonly Spot[]
): Promise<string[]> {
  const session = await page.context().newCDPSession(page);
  try {
    const { data } = await session.send("Page.captureScreenshot", {
      format: "png",
    });
    const { data: pixels, info } = await sharp(Buffer.from(data, "base64"))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return spots.map(([x, y]) => {
      const at =
        (Math.floor(info.height * y) * info.width +
          Math.floor(info.width * x)) *
        info.channels;
      return [...pixels.subarray(at, at + 3)].join(",");
    });
  } finally {
    await session.detach();
  }
}

/** 窓の中央に出ている色。 */
export async function shownColor(page: Page): Promise<string> {
  const [color] = await shownColors(page, [[0.5, 0.5]]);
  return color!;
}
