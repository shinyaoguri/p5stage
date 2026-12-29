/**
 * スタジオの公開判定 (#1172)。
 *
 * 環境と段階はローカル専用のビルドでだけ要求ごとに替える (`fixtures/release-context.ts`)。
 * API の全部の操作は `apps/web/test/studio-release.test.ts` が見るので、ここでは画面の入口・
 * 直接 URL・キャッシュ・開いたままの画面と、本人の作品が残ることを確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  answerConfirm,
  login,
  loginAsSecondViewer,
  openAccountMenu,
  openEditor,
  openInfoPanel,
  openShareMenu,
  saveNewSketch,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";
import {
  addCollection,
  collection,
  createStudioAsHost,
  formsReady,
  gotoCollection,
  inviteUrl,
  joinAsMember,
  memberContext,
  openSettings,
  setAccess,
} from "./studio-helpers";

type Phase = "dev" | "beta" | "production";
const LIST_PATH = "/explore/studios";
const STUDIO_LINKS = `a[href="${LIST_PATH}"], a[href^="/studios"]`;

/** 本番と同じ環境で、段階だけを替えるヘッダー。 */
function policy(
  participation: Phase,
  hosting: Phase,
  environment: Phase = "production"
): Record<string, string> {
  return {
    "X-Test-Environment": environment,
    "X-Test-Participation": participation,
    "X-Test-Hosting": hosting,
    "X-Test-Others": "production",
  };
}
const HOSTING_CLOSED = policy("production", "beta");
const STUDIOS_CLOSED = policy("beta", "beta");

async function statusOf(page: Page, path: string): Promise<number> {
  const response = await page.goto(path);
  if (response === null) throw new Error(`応答がありません: ${path}`);
  if (response.status() === 404)
    expect(response.headers()["cache-control"]).toContain("no-store");
  return response.status();
}

test("環境と段階の組み合わせで、スタジオの入口と開設を出し分ける", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  for (const [environment, participation, hosting, browse, create] of [
    ["dev", "dev", "dev", true, true],
    ["beta", "beta", "dev", true, false],
    ["beta", "dev", "beta", false, false],
    ["production", "production", "beta", true, false],
    ["production", "beta", "production", false, false],
    ["production", "production", "production", true, true],
  ] as const) {
    const headers = policy(participation, hosting, environment);
    await page.setExtraHTTPHeaders(headers);
    expect(await statusOf(page, LIST_PATH)).toBe(browse ? 200 : 404);
    expect(await statusOf(page, "/studios")).toBe(browse ? 200 : 404);
    await expect(page.locator("#studio-create-form")).toHaveCount(
      create ? 1 : 0
    );

    const home = await page.goto("/");
    // 人によって変わる Dev だけが、共有キャッシュに載らない (#1168)。
    const shared = environment !== "dev";
    expect(home?.headers()["cache-control"]).toContain(
      shared ? "public" : "no-store"
    );
    await expect(page.locator(".site-nav")).toBeVisible();
    await expect(
      page.locator(`.site-nav a[href="${LIST_PATH}"], .studio-shelf`)
    ).toHaveCount(browse ? 2 : 0);

    const created = await page.request.post("/api/studios", {
      headers: { Origin: WEB_ORIGIN, ...headers },
      data: { title: "公開判定の確認" },
    });
    expect(created.status()).toBe(create ? 201 : 403);
  }
});

test("主催の段階だけを戻すと、参加と狭める操作を残して主催の変更を止める", async ({
  page,
  browser,
}) => {
  test.slow();
  const title = `公開判定 ${String(Date.now())}`;
  const id = await createStudioAsHost(page, { title });
  await addCollection(page, { title: "第 1 回" });
  const invite = await inviteUrl(page);
  await openSettings(page, id);
  await setAccess(page, "unlisted", "invite");

  // 開いたままのフォーム。段階が戻った後の送信を断り、入力を残す。
  await page.goto("/studios");
  const create = page.locator("#studio-create-form");
  await create.getByLabel("タイトル").fill("書きかけのスタジオ");
  await page.setExtraHTTPHeaders(HOSTING_CLOSED);
  await create.getByRole("button", { name: "作る" }).click();
  await expect(create.locator("[data-form-status]")).toContainText(
    "この環境ではスタジオの開設と変更ができません"
  );
  await expect(create.getByLabel("タイトル")).toHaveValue("書きかけのスタジオ");

  await page.goto("/studios");
  await expect(page.locator("#studios-create-unavailable")).toBeVisible();
  await expect(page.getByRole("link", { name: title })).toBeVisible();

  // スタジオのページは読める。招待とコレクションを足す口だけが無い。
  await page.goto(`/studios/${id}`);
  await expect(page.locator("#studio-title")).toHaveText(title);
  await expect(page.locator("#studio-settings-link")).toBeVisible();
  await expect(
    page.locator("#studio-invite, #collection-create-open")
  ).toHaveCount(0);

  // 参加と提出の口は、メンバーにはそのまま。
  const context = await memberContext(browser);
  const member = await context.newPage();
  try {
    await openEditor(member);
    await login(member);
    await member.setExtraHTTPHeaders(HOSTING_CLOSED);
    await member.goto(invite);
    await member.getByRole("button", { name: "参加する" }).click();
    await expect(member).toHaveURL(`/studios/${id}`);
    await gotoCollection(member, "第 1 回");
    await expect(
      collection(member, "第 1 回").getByRole("button", { name: "作品を出す" })
    ).toBeEnabled();
  } finally {
    await context.close();
  }

  await gotoCollection(page, "第 1 回");
  const own = collection(page, "第 1 回");
  await expect(own.locator("[data-collection-menu-toggle]")).toBeEnabled();
  await expect(own.locator("[data-open-entry]")).toHaveCount(0);
  await expect(own.locator("dialog[data-collection-edit]")).toHaveCount(0);

  // 設定は開け、狭める操作だけが並ぶ。
  await openSettings(page, id);
  await expect(page.locator("#studio-hosting-unavailable")).toBeVisible();
  await expect(
    page.locator("#studio-invite, #studio-edit, #studio-order")
  ).toHaveCount(0);
  await expect(
    page.locator("#studio-duplicate, [data-host-change='promote']")
  ).toHaveCount(0);
  await expect(page.locator("[data-member-remove]")).toHaveCount(1);
  await expect(page.locator("[data-studio-delete]")).toBeVisible();
  await page.getByRole("button", { name: "主催とメンバーだけに戻す" }).click();
  await expect(page.locator("#studio-access")).toHaveCount(0);
  await formsReady(page);
  await page.getByRole("button", { name: "受付を閉じる" }).click();
  expect(await answerConfirm(page, "受付を閉じる")).toContain(
    "この環境では開け直せません"
  );
  await expect(page.locator("#studio-reception")).toHaveCount(0);

  await page.goto(`/studios/${id}`);
  await expect(page.locator("#studio-visibility")).toHaveAttribute(
    "data-visibility",
    "members"
  );
  await expect(page.locator(".studio-archived")).toBeVisible();
});

test("参加の段階を戻すと、スタジオへの入口を閉じ、本人の作品だけを残す", async ({
  page,
  browser,
}) => {
  test.slow();
  const id = await createStudioAsHost(page, { title: "閉じるスタジオ" });
  await addCollection(page, { title: "第 1 回" });
  const invite = await inviteUrl(page);
  await gotoCollection(page, "第 1 回");
  const collectionPath = new URL(page.url()).pathname;

  const context = await memberContext(browser);
  const member = await context.newPage();
  try {
    await joinAsMember(member, id, invite);
    await openEditor(member);
    const sketchId = await saveNewSketch(member, "手元に残る作品", "unlisted");

    for (const [target, headers] of [
      [member, STUDIOS_CLOSED],
      [page, STUDIOS_CLOSED],
      [page, { "X-Test-Environment": "dev", "X-Test-Removed": "1" }],
    ] as const) {
      await target.setExtraHTTPHeaders(headers);
      for (const path of [
        "/studios",
        LIST_PATH,
        `/studios/${id}`,
        `/studios/${id}/settings`,
        new URL(invite).pathname,
        collectionPath,
        `${collectionPath}/progress`,
        `${collectionPath}/lineage`,
      ])
        expect(await statusOf(target, path), path).toBe(404);

      for (const path of ["/", "/search?q=スタジオ"]) {
        const response = await target.goto(path);
        expect(response?.status()).toBe(200);
        await expect(target.locator("#site-account")).toHaveAttribute(
          "data-ready",
          "true"
        );
        await expect(
          target.locator(STUDIO_LINKS).filter({ visible: true })
        ).toHaveCount(0);
      }
      await openAccountMenuOfHeader(target);
      await expect(
        target.locator("#site-account-menu").getByText("自分のページ")
      ).toBeVisible();
      await expect(
        target.locator("#site-account-menu").getByText("スタジオ")
      ).toBeHidden();
    }

    // 本人の作品は、段階を戻しても開けて、手元に取り出せる。
    expect((await member.goto(`/s/${sketchId}`))?.status()).toBe(200);
    await member.goto(`/edit?sketch=${sketchId}`);
    const panel = await openInfoPanel(member);
    const event = member.waitForEvent("download");
    await panel.locator("#sketch-download").press("Enter");
    expect((await event).suggestedFilename()).toMatch(/\.zip$/);

    // エディタでも、スタジオの項目だけが無い。
    await openAccountMenu(member);
    const menu = member.locator("#account-menu");
    await expect(menu.getByText("自分のページ")).toBeVisible();
    await expect(menu.getByText("スタジオ")).toBeHidden();
    await member.keyboard.press("Escape");
    await openShareMenu(member);
    await expect(member.locator("#studio-submit")).toBeHidden();
  } finally {
    await context.close();
  }
});

/** 一覧のページのヘッダーにあるアカウントのメニューを開く。 */
async function openAccountMenuOfHeader(page: Page): Promise<void> {
  await page.locator("#site-account .site-account-toggle").click();
}

test("未ログインと所属していない人には、段階に関係なく非公開のスタジオを見せない", async ({
  page,
  browser,
}) => {
  const id = await createStudioAsHost(page, { title: "所属者だけのスタジオ" });
  const context = await browser.newContext();
  const other = await context.newPage();
  try {
    await other.setExtraHTTPHeaders(policy("production", "production"));
    expect(await statusOf(other, `/studios/${id}`)).toBe(404);
    await other.setExtraHTTPHeaders({});
    await openEditor(other);
    await loginAsSecondViewer(other);
    await other.setExtraHTTPHeaders(policy("production", "production"));
    expect(await statusOf(other, `/studios/${id}`)).toBe(404);
  } finally {
    await context.close();
  }
});
