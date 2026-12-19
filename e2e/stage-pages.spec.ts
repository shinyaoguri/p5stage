import { expect, test } from "@playwright/test";

for (const width of [1280, 768, 390]) {
  test(
    "ステージの一覧と詳細で同じ模型の視点と権限を比べる " + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/design#trial-stage-pages");
      for (const option of ["A", "B"]) {
        const sample = page.locator(
          '#trial-stage-pages [data-option="' + option + '"]'
        );
        const open = sample.locator("[data-open-stage]");
        const detail = sample.locator("[data-stage-detail]:visible");
        const fits = async () =>
          expect(
            await sample.evaluate((el) => el.scrollWidth - el.clientWidth)
          ).toBeLessThanOrEqual(1);
        await expect(open).toHaveCount(3);
        await expect(sample).not.toContainText("非掲載の倉庫");
        await fits();
        if (width === 1280) {
          const aligned = await open.first().evaluate((row) => {
            const center = (item: Element) => {
              const r = item.getBoundingClientRect();
              return r.top + r.height / 2;
            };
            const ys = Array.from(
              row.querySelectorAll("strong,.who,.spec"),
              center
            );
            return Math.max(...ys) - Math.min(...ys) < 1;
          });
          expect(aligned).toBe(option === "B");
        }
        await open.first().focus();
        await page.keyboard.press("Enter");
        await expect(detail).toContainText("白い箱");
        const model = await detail.locator(".model").boundingBox();
        const info = await detail.locator(".info").boundingBox();
        expect(model && info && info.x >= model.x + model.width - 1).toBe(
          width === 1280 && option === "B"
        );
        await fits();
        await expect(
          detail.getByRole("button", { name: "編集する" })
        ).toHaveCount(0);
        await detail.getByRole("button", { name: "上から" }).click();
        await expect(detail.locator('[data-view="top"]')).toBeVisible();
        await detail.getByRole("button", { name: "複製する" }).click();
        await expect(sample.getByRole("status")).toContainText("白い箱");
        await detail.getByRole("button", { name: "Cast で開く" }).click();
        await expect(sample.getByRole("status")).toContainText("Cast");
        await fits();
        await page.keyboard.press("Escape");
        await expect(open.first()).toBeFocused();
        await sample
          .getByRole("button", { name: "自分の公開ステージ" })
          .click();
        await expect(sample.locator("[data-open-stage]:visible")).toHaveCount(
          1
        );
        await sample.locator("[data-open-stage]:visible").click();
        await expect(
          detail.getByRole("button", { name: "編集する" })
        ).toBeVisible();
        await detail.getByRole("button", { name: "一覧に戻る" }).click();
        await sample.getByLabel("公開ステージがない場合").check();
        await expect(sample.locator("[data-open-stage]:visible")).toHaveCount(
          0
        );
        await sample.getByRole("button", { name: "ステージを作る" }).click();
        await expect(sample.getByRole("status")).toContainText("/stages/new");
        await fits();
      }
    }
  );
}
