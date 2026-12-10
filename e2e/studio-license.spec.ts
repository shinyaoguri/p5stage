/**
 * スタジオの既定のライセンス (#291 / ADR 0044 の決定 6)。
 *
 * 確かめる約束:
 *
 * - 既定が無いスタジオでは、作品を出す欄にライセンスの知らせを出さない
 * - 主催が既定を決めると見出しに出る。作品を出す欄で、選んだ作品のライセンスが既定と
 *   違えば知らせ、「既定に変える」を選んで出すと作品のライセンスが既定になる
 * - **変えずに出してもよい** — 選ばなければ作品のライセンスはそのまま
 */

import { expect, test, type Page } from "@playwright/test";

import {
  addCollection,
  collection,
  createStudioAsHost,
  entry,
  formsReady,
  inviteUrl,
  joinAsMember,
  memberContext,
  chooseSketch,
  openEntryPanel,
  openSettings,
  saveMemberSketch,
} from "./studio-helpers";

/** 持ち主として作品の今のライセンスを引く (作品ページは共有キャッシュに載るので見ない)。 */
async function currentLicense(
  page: Page,
  sketchId: string
): Promise<string | null> {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/sketches/${id}/license`);
    const body = (await response.json()) as { license: string | null };
    return body.license;
  }, sketchId);
}

/** 自分の作品を選んで出す。出せると描き直されるので、それを待つ。 */
async function addWithAdvice(
  page: Page,
  collectionTitle: string,
  sketch: { readonly id: string; readonly title: string },
  adopt: boolean
): Promise<void> {
  const panel = await openEntryPanel(collection(page, collectionTitle));
  await chooseSketch(panel, sketch.id);
  const advice = panel.locator("[data-license-advice]");
  await expect(advice).toContainText("CC BY-SA 4.0");
  await expect(advice).toContainText("変えずに出してもかまいません");
  if (adopt) {
    await advice.getByLabel(/既定の CC BY 4.0 に変える/).check();
  }
  const reloaded = page.waitForEvent("load");
  await panel.getByRole("button", { name: "出す", exact: true }).click();
  await reloaded;
  await expect(entry(page, collectionTitle, sketch.title)).toBeVisible();
}

test.describe("スタジオの既定のライセンス", () => {
  test("既定と違う作品を出すときに知らせ、選べば既定に変えて出せる", async ({
    page,
    browser,
  }) => {
    test.slow();
    const id = await createStudioAsHost(page, {
      title: `E2E 既定のライセンス ${Date.now()}`,
    });
    await addCollection(page, { title: "お題" });
    const invite = await inviteUrl(page);

    const context = await memberContext(browser);
    try {
      const member = await context.newPage();
      await joinAsMember(member, id, invite);
      // 新しい作品は設定の既定 (CC BY-SA 4.0) で作られる。
      const adopted = {
        id: await saveMemberSketch(member, id, "既定に変える作品"),
        title: "既定に変える作品",
      };
      const kept = {
        id: await saveMemberSketch(member, id, "そのままの作品"),
        title: "そのままの作品",
      };

      // 既定が無いうちは、出すダイアログにライセンスの知らせは無い。
      const before = await openEntryPanel(collection(member, "お題"));
      await chooseSketch(before, kept.id);
      await expect(before.locator("[data-license-advice]")).toBeHidden();
      await before.getByRole("button", { name: "やめる" }).click();
      await expect(member.locator("#studio-license")).toHaveCount(0);

      // 主催が設定 (#397) で既定を CC BY 4.0 にする。
      await openSettings(page, id);
      const edit = page.locator("#studio-edit");
      await edit
        .getByLabel("既定のライセンス (任意)")
        .selectOption("CC-BY-4.0");
      // 保存できると設定ページが自分で描き直す。応答だけ待って次へ遷移すると、
      // その描き直しとぶつかって遷移が中断される (#464)。描き直しの完了まで待つ。
      const reloaded = page.waitForEvent("load");
      await edit.getByRole("button", { name: "保存" }).click();
      await reloaded;
      await page.goto(`/studios/${id}`);
      await expect(page.locator("#studio-license")).toContainText("CC BY 4.0");

      // メンバーの側: 見出しに出て、違う作品を選ぶと知らせる。
      await member.reload();
      await formsReady(member);
      await expect(member.locator("#studio-license")).toContainText(
        "CC BY 4.0"
      );

      // 既定に変えて出す。
      await addWithAdvice(member, "お題", adopted, true);
      expect(await currentLicense(member, adopted.id)).toBe("CC-BY-4.0");

      // 変えずに出す。作品のライセンスはそのまま。
      await formsReady(member);
      await addWithAdvice(member, "お題", kept, false);
      expect(await currentLicense(member, kept.id)).toBe("CC-BY-SA-4.0");

      // 既定に揃った作品を選び直すと、揃っていることだけを言う。
      const panel = await openEntryPanel(collection(member, "お題"));
      await chooseSketch(panel, adopted.id);
      await expect(panel.locator("[data-license-advice]")).toContainText(
        "既定のライセンス (CC BY 4.0) です"
      );
      await expect(
        panel.locator("[data-license-advice] input[type='checkbox']")
      ).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
