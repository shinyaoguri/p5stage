import { expect, test, type Page } from "@playwright/test";
import {
  consoleLines,
  consolePanel,
  expectGeneration,
  openEditor,
  replaceEditorContent,
  openInspector,
} from "./helpers";

async function run(page: Page, code: string) {
  await openEditor(page);
  await expect(consolePanel(page)).toBeHidden();
  await replaceEditorContent(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, 2);
}

test("最後のエラーを下端に残し、読み返している間は末尾へ動かさない", async ({
  page,
}) => {
  await run(
    page,
    `console.error("boom");console.error("boom");for(let i=0;i<=200;i++)console.log("frame "+i);
  addEventListener("message",e=>{if(e.data==="append")console.log("another");if(e.data==="fail")console.error("later")})`
  );
  const send = (message: string) =>
    page
      .frames()
      .find((f) => f.url() === "about:srcdoc")!
      .evaluate((data) => window.postMessage(data, "*"), message);
  const panel = consolePanel(page);
  const history = panel.locator(".console-history");
  // 200 行から外れたエラーも残り、最新の行も操作なしで見えている。
  await expect(panel.getByRole("status")).toHaveText("boom");
  await expect(panel.locator(".console-pinned .console-line-count")).toHaveText(
    "2"
  );
  await expect(consoleLines(page)).toHaveCount(200);
  await expect(consoleLines(page).last()).toHaveText("frame 200");
  await expect(consoleLines(page).last()).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.activeElement?.closest("#editor") !== null
    )
  ).toBe(true);
  // 件数と消去は、触れるまで見えない。
  const head = panel.locator(".console-panel-head");
  await expect(head).toHaveCSS("opacity", "0");
  await consoleLines(page).last().locator(".console-line-message").hover();
  await expect(head).toHaveCSS("opacity", "1");
  await expect(panel.locator(".console-panel-count")).toContainText("203 件");

  await history.evaluate((el) => {
    el.scrollTop = 0;
  });
  await send("append");
  await expect(consoleLines(page).last()).toHaveText("another");
  expect(await history.evaluate((el) => el.scrollTop)).toBe(0);
  // 新しいエラーは固定した所だけに出し、並びには重ねない。
  await send("fail");
  await expect(panel.getByRole("status")).toHaveText("later");
  await expect(consoleLines(page).last()).toBeHidden();
  // 次のエラーが来たら、前のエラーは並びへ戻る。
  await send("append");
  await expect(consoleLines(page).last()).toBeVisible();

  await page.mouse.move(100, 300);
  await expect(head).toHaveCSS("opacity", "0");
  await history.focus();
  await expect(head).toHaveCSS("opacity", "1");
  await panel.getByRole("button", { name: "消去" }).click();
  await expect(panel).toBeHidden();
  await expect(panel).not.toContainText("later");
});

test("文字の無い所のクリックはコードへ通り、最終行は出力の上まで送れる", async ({
  page,
}) => {
  await run(
    page,
    'console.log("a");console.log("b");console.error("c");' +
      "\n// line".repeat(80)
  );
  await page.locator("#inspect-close").click();
  await expect(consolePanel(page)).toBeVisible();
  const blank = await page.locator("#console").evaluate((el) => {
    const line = el
      .querySelector(".console-line:not([hidden])")!
      .getBoundingClientRect();
    const target = document.elementFromPoint(line.right - 60, line.top + 8);
    return target?.closest("#editor") != null;
  });
  expect(blank).toBe(true);

  await page.mouse.move(200, 300);
  // 出力の高さが決まる前に送ると端まで届かないので、測るたびに送る。
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 5000);
      return page.evaluate(() => {
        const bottoms = [
          ...document.querySelectorAll("#editor .view-lines .view-line"),
        ].map((el) => el.getBoundingClientRect().bottom);
        return (
          document.querySelector("#console")!.getBoundingClientRect().top -
          Math.max(...bottoms)
        );
      });
    })
    .toBeGreaterThanOrEqual(0);
});

test("分割と高さが縮んだ画面で、出力が欄からはみ出さない", async ({ page }) => {
  await run(page, 'console.error("long ".repeat(150));console.log("frame");');
  await expect(consolePanel(page)).toBeVisible();
  await openInspector(page, "view");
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
        bottom: innerHeight - output.bottom,
        editor: rect("#editor").height,
        error: rect(".console-summary-error").height,
      };
    });
    expect(bounds.gap).toBeCloseTo(8, 0);
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeGreaterThanOrEqual(0);
    expect(bounds.editor).toBeGreaterThan(30);
    expect(bounds.error).toBeGreaterThan(0);
    expect(bounds.error).toBeLessThanOrEqual(64);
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
