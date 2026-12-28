/**
 * 版のシークバーの節目 (#915 / ADR 0915)。
 *
 * ここでしか確かめられないのは、両端のボタンがページを遷移せずに前後の節目 (編集の回の終わり・
 * 提出した版) へ飛ぶこと、提出の印がその提出を見られる人にだけ出ること、並んでいない古い版の中に
 * 節目があるときに、見つかるまで左へ伸ばしてから飛ぶこと。誰に印を返すかの細かい線は
 * `apps/web/test/studio-submission-marks.test.ts`。
 */

import { expect, test, type Page, type Route } from "@playwright/test";

import {
  login,
  openEditor,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { WEB_ORIGIN } from "./origins";
import {
  addCollection,
  addOwn,
  createStudioAsHost,
  freshLogin,
  inviteUrl,
  joinAsMember,
  memberContext,
} from "./studio-helpers";

const code = (marker: string) =>
  `function setup(){ createCanvas(120,120); background(20); noLoop(); } // ${marker}`;

const codeOf = (page: Page) =>
  page.locator('.sketch-file[data-file="sketch.js"]');
const range = (page: Page) => page.locator(".sketch-scrub-range");
const previous = (page: Page) =>
  page.getByRole("button", { name: "前の節目", exact: true });
const next = (page: Page) =>
  page.getByRole("button", { name: "次の節目", exact: true });
const marks = (page: Page) => page.locator(".sketch-scrub-mark");
const submission = (page: Page) => page.locator(".sketch-scrub-submission");

/** エディタで `markers` の順に保存し、編集の回を区切る。 */
async function editSession(
  page: Page,
  sketchId: string,
  markers: readonly string[]
): Promise<void> {
  await page.goto(`/edit?sketch=${sketchId}`);
  for (const marker of markers) {
    await typeIntoEditor(page, code(marker));
    await saveAgain(page);
  }
  await waitForSeal(page, sketchId);
}

test("前後の節目へ飛び、提出の印は見られる人にだけ出る", async ({
  page,
  browser,
}) => {
  test.slow();
  const collection = `第 1 回 ${freshLogin().slice(-4)}`;
  const studioId = await createStudioAsHost(page, { title: "節目のスタジオ" });
  await addCollection(page, { title: collection });
  const invite = await inviteUrl(page);

  const author = freshLogin();
  const context = await memberContext(browser, author);
  const outside = await memberContext(browser, freshLogin());
  const anonymous = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    // 3 回に分けて書き、2 回目の終わりに提出する: [A1] [B1 B2(提出)] [C1 C2]
    const member = await context.newPage();
    await joinAsMember(member, studioId, invite);
    await openEditor(member);
    await typeIntoEditor(member, code("MARK_A1"));
    const id = await saveNewSketch(member, "節目のある作品", "public");
    await waitForSeal(member, id);
    await editSession(member, id, ["MARK_B1", "MARK_B2"]);
    await member.goto(`/studios/${studioId}`);
    await addOwn(member, collection, { id, title: "節目のある作品" });
    await editSession(member, id, ["MARK_C1", "MARK_C2"]);

    const path = `/@${author}/${id}`;
    await member.goto(path);
    await expect(marks(member)).toHaveCount(1);
    await expect(next(member)).toHaveAttribute("aria-disabled", "true");
    await member.evaluate(() => {
      (window as unknown as { __mark?: boolean }).__mark = true;
    });

    // 最新 → 提出した版 → 書き始め。間の版 (C1・B1) には止まらない。
    await previous(member).click();
    await expect(codeOf(member)).toContainText("MARK_B2");
    await expect(submission(member)).toHaveText(`${collection}に提出`);
    await expect(marks(member)).toHaveAttribute("data-current", "1");
    await expect(range(member)).toHaveAttribute(
      "aria-valuetext",
      new RegExp(`${collection}に提出$`)
    );
    await expect(member).toHaveURL(/\?rev=[0-9a-f]+$/);
    // フォーカスはボタンに残るので、キーボードだけで続けて飛べる。
    await member.keyboard.press("Enter");
    await expect(codeOf(member)).toContainText("MARK_A1");
    await expect(submission(member)).toBeHidden();
    await expect(previous(member)).toHaveAttribute("aria-disabled", "true");
    await expect(previous(member)).toBeFocused();

    // つまみは今までどおり、1 版ずつ動く。
    await range(member).focus();
    await member.keyboard.press("ArrowRight");
    await expect(codeOf(member)).toContainText("MARK_B1");
    await next(member).click();
    await expect(codeOf(member)).toContainText("MARK_B2");
    await next(member).click();
    await expect(codeOf(member)).toContainText("MARK_C2");
    await expect(member).toHaveURL(`${WEB_ORIGIN}${path}`);
    expect(
      await member.evaluate(
        () => (window as unknown as { __mark?: boolean }).__mark
      )
    ).toBe(true);

    // 同じスタジオの主催にも印が出る。
    await page.goto(path);
    await expect(marks(page)).toHaveCount(1);

    // 所属していない人には、提出があることも返さない。節目へは飛べる (回の終わり)。
    const outsider = await outside.newPage();
    await openEditor(outsider);
    await login(outsider);
    const answered = outsider.waitForResponse(/\/submissions$/);
    await outsider.goto(path);
    expect(await (await answered).json()).toEqual({ submissions: [] });
    await previous(outsider).click();
    await expect(codeOf(outsider)).toContainText("MARK_B2");
    await expect(marks(outsider)).toHaveCount(0);
    await expect(submission(outsider)).toBeHidden();

    // 未ログインの人は、取りにも行かない。
    const guest = await anonymous.newPage();
    let asked = 0;
    guest.on("request", (request) => {
      if (request.url().endsWith("/submissions")) asked += 1;
    });
    await guest.goto(path);
    await expect(guest.locator("#sketch-actions[data-ready]")).toBeAttached();
    await previous(guest).click();
    await expect(codeOf(guest)).toContainText("MARK_B2");
    await expect(marks(guest)).toHaveCount(0);
    expect(asked).toBe(0);
  } finally {
    await context.close();
    await outside.close();
    await anonymous.close();
  }
});

test.describe("並んでいない古い版の中の節目", () => {
  const sha = (i: number) => `f${String(i).padStart(39, "0")}`;
  const OLDER = 700;
  const MILESTONE = 520;

  /** 2 版だけの作品。左の先に 700 版あり、節目は 520 番目だけ、という一覧を返す。 */
  async function longHistory(
    page: Page,
    list: (route: Route, answer: () => Promise<void>) => Promise<void>
  ): Promise<string> {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(page, code("LONG_V1"));
    const id = await saveNewSketch(page, "長い履歴の作品", "public");
    await typeIntoEditor(page, code("LONG_V2"));
    await saveAgain(page);
    await waitForSeal(page, id);

    await page.route(/\/revisions\?before=/, (route) => {
      const before =
        new URL(route.request().url()).searchParams.get("before") ?? "";
      const known = Array.from({ length: OLDER }, (_, i) => i).find(
        (i) => sha(i) === before
      );
      const from = known ?? OLDER;
      const page = Array.from({ length: Math.min(100, from) }, (_, i) => {
        const at = from - 1 - i;
        return {
          revision: sha(at),
          createdAt: 1_700_000_000_000 + at * 60_000,
          source: "copy",
          ...(at === MILESTONE ? { sessionEnd: true } : {}),
        };
      });
      return list(route, () =>
        route.fulfill({
          json: { revisions: page, more: from - page.length > 0 },
        })
      );
    });
    await page.route(/\/revisions\/f/, (route) =>
      route.fulfill({
        json: { files: { "sketch.js": code("LONG_OLD") } },
      })
    );
    await page.goto(`/@${await loginOf(page)}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    return id;
  }

  async function loginOf(page: Page): Promise<string> {
    const session = (await (
      await page.request.get("/api/auth/session")
    ).json()) as { user: { login: string } };
    return session.user.login;
  }

  test("見つかるまで左へ伸ばし、1 回で飛ぶ", async ({ page }) => {
    let lists = 0;
    await longHistory(page, (_, answer) => {
      lists += 1;
      return answer();
    });

    await previous(page).click();
    await expect(codeOf(page)).toContainText("LONG_OLD");
    await expect(page).toHaveURL(new RegExp(`\\?rev=${sha(MILESTONE)}$`));
    // 520 番目が並ぶまで (100 版ずつ 2 回) だけ取る。
    expect(lists).toBe(2);
    await expect(range(page)).toHaveAttribute("max", "201");

    // 次の節目は最新。
    await next(page).click();
    await expect(codeOf(page)).toContainText("LONG_V2");

    // その先に節目が無ければ、書き始めへ。
    await previous(page).click();
    await expect(page).toHaveURL(new RegExp(`\\?rev=${sha(MILESTONE)}$`));
    await previous(page).click();
    await expect(page).toHaveURL(new RegExp(`\\?rev=${sha(0)}$`));
    await expect(range(page)).toHaveValue("0");
    await expect(previous(page)).toHaveAttribute("aria-disabled", "true");
  });

  test("取れなければ動かずに知らせ、探している間に動かしたら飛ばない", async ({
    page,
  }) => {
    let mode: "fail" | "hold" = "hold";
    const held = Promise.withResolvers<undefined>();
    await longHistory(page, async (route, answer) => {
      if (mode === "fail") return route.fulfill({ status: 503, json: {} });
      await held.promise;
      return answer();
    });
    const caption = page.locator(".sketch-scrub-caption");

    // 探している間に、つまみを 1 つ左へ動かした。
    await previous(page).click();
    await expect(caption).toHaveText("さらに古い版を読み込んでいます");
    await range(page).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(codeOf(page)).toContainText("LONG_V1");
    held.resolve(undefined);
    // 左へは伸びるが、見ている版はそのまま。
    await expect(range(page)).toHaveAttribute("max", "101");
    await expect(range(page)).toHaveValue("100");
    await expect(codeOf(page)).toContainText("LONG_V1");

    mode = "fail";
    await previous(page).click();
    await expect(caption).toHaveText("今はこれより古い版を開けません");
    await expect(range(page)).toHaveValue("100");
    await expect(codeOf(page)).toContainText("LONG_V1");
    // 次の節目へは飛べて、知らせも消える。
    await next(page).click();
    await expect(codeOf(page)).toContainText("LONG_V2");
    await expect(caption).toHaveText("履歴");
  });
});
