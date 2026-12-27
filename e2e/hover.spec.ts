import { expect, test, type Locator } from "@playwright/test";
import { openAccountMenu, openEditor } from "./helpers";
import { setTheme } from "./theme";

function marks(target: Locator) {
  return target.evaluate((e) => {
    const style = getComputedStyle(e, "::before");
    return {
      lines: style.backgroundImage.match(/linear-gradient/g)?.length ?? 0,
      duration: style.animationDuration,
    };
  });
}

for (const colorScheme of ["dark", "light"] as const) {
  test(`メニューの外枠には十字を出さず、項目だけ反転して L 字を出す (${colorScheme})`, async ({
    page,
  }) => {
    await setTheme(page, colorScheme);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/design#menu-h");
    await page.locator("#design-menu-static > button").click();
    const panel = page.locator("#design-menu-static-panel");
    const item = panel.locator(".menu-item").first();
    const ink = await panel.evaluate((el) => getComputedStyle(el).color);
    await item.hover();
    await expect(item).toHaveCSS("background-color", ink);
    expect((await marks(item)).lines).toBe(8);
    await expect(panel.locator(":scope > svg.frame .frame-line")).toHaveCount(
      4
    );
    await expect(panel.locator(":scope > svg.frame .frame-cross")).toHaveCount(
      0
    );
  });

  test(`ホバーで反転し、離れると戻る。フォーカスと無効を保つ (${colorScheme})`, async ({
    page,
  }) => {
    await setTheme(page, colorScheme);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    const primary = page.locator(".actions .button-primary");
    const normal = page.locator(".actions .button:not(.button-primary)");
    const accent = await primary.evaluate(
      (e) => getComputedStyle(e).backgroundColor
    );
    const ink = await normal.evaluate((e) => getComputedStyle(e).color);
    expect(accent).not.toBe(ink);
    const paper = await primary.evaluate(
      (e) => getComputedStyle(e.ownerDocument.body).backgroundColor
    );
    // CI で検査前に 120ms が過ぎても開始フレームを取れるよう、再生だけを止める。
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        ".actions .button-primary:hover::before { animation-play-state: paused !important; }"
      );
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    await primary.hover();
    await expect(primary).toHaveCSS("background-color", ink, { timeout: 3000 });
    await expect(primary).toHaveCSS("border-color", accent);
    await expect(primary).toHaveCSS("color", paper);
    expect(await marks(primary)).toEqual({ lines: 8, duration: "0.12s" });
    const sizes = await primary.evaluate((e) => {
      const size = () =>
        getComputedStyle(e, "::before").backgroundSize.split(",")[0];
      const start = size();
      for (const motion of e.getAnimations({ subtree: true })) motion.finish();
      return [start, size()];
    });
    expect(sizes).toEqual(["2px 2px", "10px 2px"]);
    await normal.hover();
    await expect(normal).toHaveCSS("background-color", ink);
    expect((await marks(normal)).lines).toBe(8);
    await expect(primary).toHaveCSS("background-color", accent);
    expect((await marks(primary)).lines).toBe(0);
    await primary.focus();
    await page.keyboard.press("Tab");
    await expect(normal).toBeFocused();
    await expect(normal).toHaveCSS("outline-style", "solid");
    expect((await marks(normal)).lines).toBe(0);
    await setTheme(page, colorScheme);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await primary.hover();
    expect(await marks(primary)).toEqual({ lines: 8, duration: "0s" });

    await page.goto("/design");
    const disabled = page.locator("#components .button:disabled");
    await disabled.hover();
    expect((await marks(disabled)).lines).toBe(0);
    const danger = page.locator("#components .button-danger");
    await danger.hover();
    expect((await marks(danger)).lines).toBe(0);
    // 押せない札のチップ「タグ」。フォルダの一覧の見本 (#917) の札はリンクの中にあるので除く。
    const label = page
      .locator("#components span.chip")
      .filter({ hasText: /^タグ$/ });
    await label.hover();
    expect((await marks(label)).lines).toBe(0);
  });
}

test("狭い一覧でもタグの標線を保ち、作品には白枠を重ねて絵を反転しない", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/tags/e2e-tag");
  const chip = page.locator(".tag-chips a[aria-current]");
  const accent = await chip.evaluate(
    (e) => getComputedStyle(e).backgroundColor
  );
  await chip.hover();
  await expect(chip).not.toHaveCSS("background-color", accent);
  await expect(chip).toHaveCSS("border-color", accent);
  expect((await marks(chip)).lines).toBe(8);
  const card = page.locator(".grid-dense a.card").first();
  const caption = card.locator(".card-caption");
  const ink = await caption.evaluate((e) => getComputedStyle(e).color);
  await card.hover();
  await expect(caption).toHaveCSS("background-color", ink);
  await expect(card).toHaveCSS("filter", "none");
  expect((await marks(card)).lines).toBe(0);
  await expect(card.locator(".card-hover-frame")).toHaveCSS(
    "pointer-events",
    "none"
  );
});

test("エディタのファイル・操作列・メニューで標線を切り替える", async ({
  page,
}) => {
  await openEditor(page);
  const tab = page.locator("#file-tabs .file-tab.is-active");
  const ink = await tab.evaluate((e) => getComputedStyle(e).color);
  await tab.hover();
  await expect(tab).toHaveCSS("background-color", ink);
  await expect(tab.locator(".file-tab-name")).toHaveCSS(
    "text-decoration-line",
    "underline"
  );
  expect((await marks(tab)).lines).toBe(8);
  const paper = await tab.evaluate((e) => getComputedStyle(e).color);
  expect(paper).not.toBe(ink);
  for (const selector of ["#run", "#save", "#fullscreen"]) {
    const tool = page.locator(selector);
    await tool.hover();
    await expect(tool).toHaveCSS("background-color", ink);
    await expect(tool).toHaveCSS("color", paper);
    expect((await marks(tool)).lines).toBe(8);
  }
  expect((await marks(tab)).lines).toBe(0);
  const save = page.locator("#save");
  await save.evaluate((e) => e.setAttribute("disabled", ""));
  const inactive = await save.evaluate(
    (e) => getComputedStyle(e).backgroundColor
  );
  await save.hover();
  await expect(save).toHaveCSS("background-color", inactive);
  expect((await marks(save)).lines).toBe(0);
  await openAccountMenu(page);
  const item = page
    .locator(
      '#account-menu .menu-item:visible:not(:disabled,[aria-disabled="true"])'
    )
    .first();
  await item.hover();
  await expect(item).toHaveCSS("background-color", ink);
  expect((await marks(item)).lines).toBe(8);
});
