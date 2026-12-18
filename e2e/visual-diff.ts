import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const scenes = {
  menu: "メニュー",
  dialog: "同意ダイアログ",
  grid: "作品一覧",
  hover: "作品一覧（白枠）",
};

async function decode(path: string) {
  return sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

/** 画像の外は透明な画素とも区別する。両方の外にある点は母数に入れない。 */
export async function compareScene(
  before: string,
  after: string,
  diff: string
) {
  try {
    const [a, b] = await Promise.all([decode(before), decode(after)]);
    const width = Math.max(a.info.width, b.info.width);
    const height = Math.max(a.info.height, b.info.height);
    const data = Buffer.alloc(width * height * 3);
    let changed = 0;
    let total = 0;
    const pixel = (image: typeof a, x: number, y: number) =>
      x < image.info.width && y < image.info.height
        ? image.data.readUInt32BE((y * image.info.width + x) * 4)
        : undefined;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const left = pixel(a, x, y);
        const right = pixel(b, x, y);
        if (left === undefined && right === undefined) continue;
        total++;
        if (left !== right) {
          changed++;
          data.writeUIntBE(0xff0080, (y * width + x) * 3, 3);
        }
      }
    }
    if (!changed) return { kind: "same", detail: "一致" } as const;
    await sharp(data, { raw: { width, height, channels: 3 } })
      .png()
      .toFile(diff);
    return {
      kind: "changed",
      detail: `${a.info.width}×${a.info.height} → ${b.info.width}×${b.info.height}、${changed} / ${total} px`,
    } as const;
  } catch (error) {
    console.error(error);
    return {
      kind: "error",
      detail: "比較不能（画像の欠落・読み書き失敗）",
    } as const;
  }
}

function browserVersion(dir: string) {
  try {
    return readFileSync(join(dir, "browser.txt"), "utf8").trim();
  } catch {
    return "";
  }
}

export async function report(base: string, current: string) {
  mkdirSync(current, { recursive: true });
  const beforeVersion = browserVersion(base);
  const version = browserVersion(current);
  const lines = [
    "### 画像差分（参考）",
    "",
    `Chromium ${beforeVersion || "不明"} → ${version || "不明"} ｜ 1440×900、DPR 1、暗色、ja-JP、2026-12-18 00:00 UTC`,
    "",
  ];
  const images: { file: string; caption: string }[] = [];
  for (const [id, name] of Object.entries(scenes)) {
    const before = join(base, id + ".png");
    const after = join(current, id + ".png");
    const result =
      version && version === beforeVersion
        ? await compareScene(before, after, join(current, id + "-diff.png"))
        : { kind: "error", detail: "比較不能（撮影環境が不明または不一致）" };
    lines.push(`- ${name} ${result.detail}`);
    if (result.kind !== "changed") continue;
    copyFileSync(before, join(current, id + "-base.png"));
    for (const [suffix, label] of [
      ["-base", "変更前"],
      ["", "変更後"],
      ["-diff", "差分（ピンク）"],
    ]) {
      images.push({
        file: `visual/${id}${suffix}.png`,
        caption: `${name} ${label}（${result.detail}）`,
      });
    }
  }
  writeFileSync(join(current, "manifest.json"), JSON.stringify(images));
  return lines.join("\n");
}

if (import.meta.main) {
  const base = process.argv[2];
  if (!base) throw new Error("比較元のディレクトリを指定してください");
  console.log(await report(base, "e2e/shots/visual"));
}
