/** 作品の系譜 (#1372 / ADR 0146)。種は e2e/seed.sql の `E2ERelay…`。 */

import { expect, test, type Page } from "@playwright/test";

import {
  login,
  openEditDrawer,
  openEditor,
  openSideDrawer,
  saveNewSketch,
  typeIntoEditor,
} from "./helpers";
import { lineageOf } from "./lineage-tree";

/** 元の作品から辿った系譜。限定公開の派生 (E2ERelayDerive11) は出ない。 */
const FAMILY = [
  "E2ERelayOrigin01",
  ["E2ERelayDerive14"],
  ["E2ERelayDerive13"],
  ["E2ERelayDerive12", ["E2ERelayNext0123", ["E2ERelayNext1231"]]],
];

const work = (page: Page, id: string) =>
  page.locator(`[data-lineage-work="${id}"] > .lineage-work`);

// 種の `E2ERelay…` の作品ページは開かない。偽の GitHub に Gist が無いので凍結し、一覧から外れる。
test("作品ページの関連作品から、系譜を広げて開ける", async ({ page }) => {
  await page.goto("/@e2e-author/E2EPublicSketch0");
  const drawer = await openSideDrawer(page, "related");
  await expect(
    drawer.locator(".lineage-current > .lineage-work")
  ).toContainText("この作品");
  await drawer.getByRole("link", { name: "系譜を広げて見る" }).click();
  await expect(page).toHaveURL(/\/@e2e-author\/E2EPublicSketch0\/lineage$/);
  await expect(work(page, "E2EKinDerived001")).toBeVisible();
  await page.getByRole("link", { name: "作品へ戻る" }).click();
  await expect(page).toHaveURL(/\/@e2e-author\/E2EPublicSketch0$/);
});

test("どの世代の作品からも、元の作品からの系譜の全体が見える", async ({
  page,
}) => {
  for (const [login, id] of [
    ["e2e-relay-1", "E2ERelayOrigin01"],
    ["e2e-relay-1", "E2ERelayNext1231"],
  ] as const) {
    await page.goto(`/@${login}/${id}/lineage`);
    expect(await lineageOf(page.locator("main"))).toEqual(FAMILY);
    await expect(page.locator(".lineage-current")).toHaveAttribute(
      "data-lineage-work",
      id
    );
  }
});

test("広い画面では世代が左から右へ進み、狭い画面では縦に並ぶ", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/@e2e-relay-1/E2ERelayOrigin01/lineage");
  const boxOf = async (id: string) => (await work(page, id).boundingBox())!;
  const line = [
    "E2ERelayDerive12",
    "E2ERelayNext0123",
    "E2ERelayNext1231",
  ] as const;
  const wide = await Promise.all(line.map(boxOf));
  for (const [index, box] of wide.slice(1).entries()) {
    expect(box.x).toBeGreaterThan(wide[index]!.x + wide[index]!.width);
    expect(Math.abs(box.y - wide[index]!.y)).toBeLessThan(1);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await Promise.all(line.map(boxOf));
  for (const [index, box] of narrow.slice(1).entries()) {
    expect(box.y).toBeGreaterThan(narrow[index]!.y + narrow[index]!.height);
  }
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(0);
});

test("限定公開の作品の所で系譜は切れ、名前も URL も出ない", async ({
  page,
  request,
}) => {
  await page.goto("/@e2e-relay-4/E2ERelayNext0114/lineage");
  expect(await lineageOf(page.locator("main"))).toEqual([
    "E2ERelayNext0114",
    ["E2ERelayNext1142"],
  ]);
  await expect(page.locator(".lineage-note")).toHaveText(
    "公開されていない作品からの派生"
  );
  for (const path of [
    "/@e2e-relay-4/E2ERelayNext0114/lineage",
    "/@e2e-relay-1/E2ERelayOrigin01/lineage",
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    expect(await response.text()).not.toContain("E2ERelayDerive11");
  }

  // 限定公開の作品には、このページが無い (作品が無いときと同じ応答)。
  const hidden = await request.get("/@e2e-relay-1/E2ERelayDerive11/lineage");
  expect(hidden.status()).toBe(404);
  // 派生の無い作品は、作品ページへ送る。
  const alone = await request.get("/@e2e-kin/E2EKinSameTag001/lineage", {
    maxRedirects: 0,
  });
  expect(alone.status()).toBe(302);
});

test("派生した作品に書いた「何を変えたか」が、系譜の線に出る", async ({
  page,
}) => {
  await openEditor(page);
  await login(page);
  await typeIntoEditor(page, "function setup() { createCanvas(100, 100); }");
  const id = await saveNewSketch(page, "E2E 一言の元", "public");
  const headers = { Origin: new URL(page.url()).origin };

  // 派生でない作品には欄が無く、送っても受け付けない。
  await openEditDrawer(page);
  await expect(page.locator("#description-input")).toBeVisible();
  await expect(page.locator("#remix-note-input")).toBeHidden();
  const refused = await page.request.patch(`/api/sketches/${id}`, {
    headers,
    data: { remixNote: "色を変えた" },
  });
  expect(refused.status()).toBe(400);

  const fork = await page.request.post(`/api/sketches/${id}/fork`, { headers });
  expect(fork.ok()).toBe(true);
  const derived = ((await fork.json()) as { sketch: { id: string } }).sketch.id;

  await page.goto(`/edit?sketch=${derived}`);
  await openEditDrawer(page);
  const note = page.locator("#remix-note-input");
  await note.fill("円を<b>三角</b>に変えた");
  await note.press("Enter");
  await expect(page.locator("#sketch-info-confirm")).toHaveText("保存しました");
  await page.reload();
  await openEditDrawer(page);
  await expect(note).toHaveValue("円を<b>三角</b>に変えた");

  await page.goto(`/s/${derived}`);
  const drawer = await openSideDrawer(page, "related");
  await expect(
    drawer.locator(`[data-lineage-work="${derived}"] .lineage-change`)
  ).toHaveText("円を<b>三角</b>に変えた");
});
