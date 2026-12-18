import { expect, test } from "@playwright/test";

const url = "/design#trial-quiet-reference";
const scene = (option: string) =>
  `#trial-quiet-reference [data-option="${option}"] .desk`;

test("打鍵と復帰は案ごとに閉じ、固定した資料・エラー・選択位置を保つ", async ({
  page,
}) => {
  await page.goto(url);
  const a = page.locator(scene("A"));
  const b = page.locator(scene("B"));
  await expect(a).toBeVisible({ timeout: 4000 });
  for (const desk of [a, b]) {
    const code = desk.locator("textarea");
    const panel = desk.locator(".reference");
    const pin = desk.getByRole("button", { name: "固定", exact: true });
    await code.focus();
    await code.press("Control+a");
    await expect(desk).not.toHaveAttribute("data-quiet", "");
    await code.fill("circle(30, 30, 16);");
    await code.press("Space");
    await page.mouse.move(0, 0);
    await expect(desk).toHaveAttribute("data-quiet", "");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-bar-quiet",
      /.*/
    );
    await expect(desk === a ? b : a).not.toHaveAttribute("data-quiet", "");
    await expect(panel).toHaveCSS("opacity", desk === a ? "0.38" : "1");
    await expect(desk.locator(".menu-host")).toHaveCSS("opacity", "0.19");
    await expect(panel.locator(".frame-cross")).toHaveCount(4);
    await desk.locator(".art").hover({ position: { x: 10, y: 105 } });
    await expect(desk).toHaveAttribute("data-quiet", "");
    await code.press("Tab");
    await expect(pin).toBeFocused();
    await expect(desk).not.toHaveAttribute("data-quiet", "");
    await pin.click();
    await code.fill("fill(200);");
    await code.press("Space");
    await expect(panel.locator("code").first()).toContainText("circle");
    await code.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(2, 5)
    );
    await desk
      .locator("..")
      .getByRole("button", { name: "エラーを出す" })
      .click();
    await desk
      .locator("..")
      .getByRole("button", { name: "ログを追加" })
      .click();
    await expect(desk.locator(".error")).toBeVisible();
    await expect(desk.locator(".log")).toContainText("1");
    await desk.locator("[popovertarget]").click();
    await expect(desk.locator(".menu-panel:popover-open")).toHaveCount(1);
    await expect(desk.locator(".menu-panel .frame-cross")).toHaveCount(0);
    await desk.getByRole("button", { name: "コードに戻る" }).click();
    await expect(code).toBeFocused();
    expect(
      await code.evaluate((el: HTMLTextAreaElement) => [
        el.selectionStart,
        el.selectionEnd,
      ])
    ).toEqual([2, 5]);
    await code.press("x");
    await expect(desk).toHaveAttribute("data-quiet", "");
    // 閉じたパネルの下にある資料へポインタが入り直しても、打鍵の後は薄いまま。
    await expect(desk.locator(".menu-panel")).toHaveCSS("display", "none");
    await expect(desk.locator(".log")).toHaveCSS("opacity", "0.19");
    await expect(desk.locator(".error")).toHaveCSS("opacity", "1");
    await expect(desk.locator(".sharing")).toHaveCSS("opacity", "1");
    await expect(desk.locator(".failed")).toHaveCSS("opacity", "1");
    await desk.locator(".sharing").click();
    await expect(desk.locator(".sharing")).toContainText("停止中");
  }
});

test("狭幅と横向きでも入力・資料・停止を見切らず、動き低減と変換中の入力を保つ", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto(url);
  const b = page.locator(scene("B"));
  await b.locator("textarea").focus();
  await b.locator("textarea").dispatchEvent("compositionstart");
  await b.locator("textarea").dispatchEvent("input", { isComposing: true });
  await expect(b).toHaveAttribute("data-quiet", "");
  await expect(b.locator(".reference")).toHaveCSS("transition-duration", "0s");
  for (const [width, height] of [
    [320, 650],
    [540, 760],
    [541, 760],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    const layout = await b.evaluate((el) => {
      const rect = (s: string) => el.querySelector(s)!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const code = rect("textarea"),
        panel = rect(".reference");
      return {
        fits: [
          "textarea",
          ".reference",
          ".sharing",
          ".failed",
          ".error",
          "[popovertarget]",
        ].every((s) => {
          const r = rect(s);
          return (
            !r.width ||
            (r.left >= box.left - 1 &&
              r.right <= box.right + 1 &&
              r.bottom <= box.bottom + 1)
          );
        }),
        below: panel.top >= code.bottom,
        overlap: panel.left < code.right && panel.top < code.bottom,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(layout).toEqual({
      fits: true,
      below: width <= 540,
      overlap: false,
      overflow: 0,
    });
  }
});

test("固定を外すと行に追従し、全画面の終了後も資料は残る", async ({ page }) => {
  await page.goto(url);
  const desk = page.locator(scene("B"));
  const input = desk.locator("textarea");
  await input.fill("fill(200);");
  await expect(desk.locator(".reading code:visible").first()).toHaveText(
    "fill(gray)"
  );
  await desk.locator(".pin").click();
  await input.fill("circle(1, 2, 3);");
  await expect(desk.locator(".reading code:visible").first()).toHaveText(
    "fill(gray)"
  );
  await desk.locator(".pin").click();
  await expect(desk.locator(".reading code:visible").first()).toHaveText(
    "circle(x, y, d)"
  );
  const screen = page.locator(
    '#trial-quiet-reference [data-option="B"] [data-screen]'
  );
  await screen.click();
  await expect(screen).toHaveText("全画面を終了");
  await screen.click();
  await expect(screen).toHaveText("全画面");
  await expect(input).toHaveValue("circle(1, 2, 3);");
});

test.describe("資料のタッチ", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 650 } });
  test("最初のタップで固定し、共有の停止は見本の中だけで行う", async ({
    page,
  }) => {
    const writes: string[] = [];
    page.on("request", (req) => {
      if (
        !["GET", "HEAD"].includes(req.method()) &&
        new URL(req.url()).pathname.startsWith("/api/")
      )
        writes.push(req.url());
    });
    await page.goto(url);
    const b = page.locator(scene("B"));
    await b.locator("textarea").press("x");
    const pin = b.getByRole("button", { name: "固定", exact: true });
    await pin.tap();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await b.locator(".sharing").tap();
    await expect(b.locator(".sharing")).toContainText("停止中");
    expect(writes).toEqual([]);
  });
});
