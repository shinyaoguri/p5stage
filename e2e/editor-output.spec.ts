import { expect, test, type Page } from "@playwright/test";
import {
  consoleLines,
  consolePanel,
  expectGeneration,
  openEditor,
  replaceEditorContent,
} from "./helpers";

async function run(page: Page, code: string) {
  await openEditor(page);
  await expect(consolePanel(page)).toBeHidden();
  await replaceEditorContent(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
}

test("直近のエラーを残して最新行を表示し、履歴は開いた時だけ末尾へ進む", async ({
  page,
}) => {
  await run(
    page,
    `console.error("boom");console.error("boom");for(let i=0;i<=200;i++)console.log("frame "+i);
  addEventListener("message",e=>{if(e.data==="append")console.log("another")})`
  );
  const panel = consolePanel(page);
  await expect(panel.locator(".console-panel-count")).toContainText("203 件");
  await expect(panel.locator(".console-panel-toggle")).toHaveAttribute(
    "aria-expanded",
    "false"
  );
  await expect(panel.getByRole("status")).toHaveText("boom");
  await expect(panel.locator(".console-latest")).toHaveText("frame 200");
  await expect(consoleLines(page)).toHaveCount(200);
  await expect(page.locator("#editor")).toContainText("boom");
  expect(
    await page.evaluate(
      () => document.activeElement?.closest("#editor") !== null
    )
  ).toBe(true);
  await panel.locator(".console-panel-toggle").click();
  const history = panel.locator(".console-history");
  await expect(history).toBeVisible();
  await expect(history.locator(".console-archived")).toContainText("boom");
  expect(await history.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await history.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page
    .frames()
    .find((f) => f.url() === "about:srcdoc")!
    .evaluate(() => window.postMessage("append", "*"));
  await expect(consoleLines(page).last()).toHaveText("another");
  expect(await history.evaluate((el) => el.scrollTop)).toBe(0);
  await panel.getByRole("button", { name: "消去" }).click();
  await expect(panel).toBeHidden();
  await expect(panel).not.toContainText("boom");
});

test("分割と高さが縮んだ画面でエラーとコードの下端を守る", async ({ page }) => {
  await run(page, 'console.error("long ".repeat(150));console.log("frame");');
  await expect(consolePanel(page)).toBeVisible();
  await page.locator("#view-split").click();
  for (const width of [540, 541, 600, 601, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 370 : 740 });
    const bounds = await page.evaluate(() => {
      const rect = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const output = rect("#console");
      return {
        gap:
          (innerWidth > 600 ? rect("#stage").left : innerWidth) - output.right,
        left: output.left,
        space: output.top - rect("#editor").bottom,
        editor: rect("#editor").height,
        error: rect(".console-summary-error").height,
      };
    });
    expect(bounds.gap).toBeCloseTo(8, 0);
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.space).toBeGreaterThanOrEqual(0);
    expect(bounds.editor).toBeGreaterThan(30);
    expect(bounds.error).toBeGreaterThan(0);
    expect(bounds.error).toBeLessThanOrEqual(36);
  }
});

test("描画予約中に消去した行は次のフレームで戻らない", async ({ page }) => {
  await run(page, 'console.log("first")');
  await expect(consolePanel(page)).toContainText("first");
  await page.evaluate(async () => {
    const frame = document.querySelector<HTMLIFrameElement>(
      "#stage iframe.preview-frame"
    )!;
    function send(message: string) {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          origin: new URL(frame.src).origin,
          data: {
            channel: "p5stage",
            message: { type: "console", level: "error", timestamp: 1, message },
          },
        })
      );
    }
    send("discard");
    document.querySelector<HTMLButtonElement>(".console-panel-clear")!.click();
    await new Promise(requestAnimationFrame);
    if (!document.querySelector<HTMLElement>("#console")!.hidden)
      throw new Error("消去後に再描画された");
    send("second");
  });
  await expect(consolePanel(page)).toContainText("second");
  await expect(consolePanel(page)).not.toContainText("discard");
  await expect(consoleLines(page)).toHaveCount(1);
});
