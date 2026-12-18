import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it } from "vitest";
import { compareScene, report } from "../visual-diff";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "visual-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function png(name: string, pixels: number[], width = 2) {
  await sharp(Buffer.from(pixels), {
    raw: { width, height: pixels.length / width, channels: 1 },
  })
    .png()
    .toFile(join(dir, name + ".png"));
}
async function compare() {
  return compareScene(
    join(dir, "before.png"),
    join(dir, "after.png"),
    join(dir, "diff.png")
  );
}
it("同じ画素は一致、1 階調だけ変えた 1 画素も差分に残す", async () => {
  await png("before", [0, 1]);
  await png("after", [0, 1]);
  expect((await compare()).detail).toBe("一致");
  await png("after", [0, 2]);
  expect((await compare()).detail).toContain("1 / 2 px");
  const diff = await sharp(join(dir, "diff.png"))
    .removeAlpha()
    .raw()
    .toBuffer();
  expect([...diff.subarray(3)]).toEqual([255, 0, 128]);
});
it("全画素が黒でも縦横の違いを検出し、両画像の端まで描く", async () => {
  await png("before", [0, 0]);
  await png("after", [0, 0], 1);
  expect((await compare()).detail).toContain("2×1 → 1×2");
  expect(await sharp(join(dir, "diff.png")).metadata()).toMatchObject({
    width: 2,
    height: 2,
  });
});
it("欠落や壊れた画像は比較不能", async () => {
  await png("before", [0, 1]);
  expect((await compare()).detail).toContain("比較不能");
  writeFileSync(join(dir, "after.png"), "invalid");
  expect((await compare()).detail).toContain("比較不能");
});

it("差がある場面だけ 3 枚を共有し、欠落は一致に数えない", async () => {
  const base = join(dir, "base");
  const current = join(dir, "current");
  const manifest = () =>
    JSON.parse(readFileSync(join(current, "manifest.json"), "utf8"));
  for (const name of ["base", "current"]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "browser.txt"), "160.0");
    await png(name + "/menu", [0, name === "base" ? 0 : 1]);
    await png(name + "/grid", [0, 1]);
  }
  const summary = await report(base, current);
  expect(summary).toContain("1 / 2 px");
  expect(summary).toContain("作品一覧 一致");
  expect(summary).toContain("同意ダイアログ 比較不能");
  expect(manifest().map((entry: { file: string }) => entry.file)).toEqual([
    "visual/menu-base.png",
    "visual/menu.png",
    "visual/menu-diff.png",
  ]);
  writeFileSync(join(current, "browser.txt"), "161.0");
  expect(await report(base, current)).toContain("作品一覧 比較不能");
  expect(manifest()).toEqual([]);
});
