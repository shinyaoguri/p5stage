/**
 * 手元の開発サーバ (`npm run dev`) の D1 / R2 にサンプル作品を置く (`npm run seed:samples`)。
 *
 * 何を置くかは `scripts/samples/catalog.ts`、SQL と中身の組み立ては `scripts/samples/plan.ts`。
 * ここは書き込みだけを受け持つ。
 *
 * 1. 各版の中身を R2 (`p5stage-content` の `gists/`) へ
 * 2. 今の版をブラウザ (Playwright の chromium) で開いてサムネイルを撮り、R2 の `thumbs/` へ
 *    (ブラウザが無ければ飛ばす。カードが灰色の枠になるだけ)
 * 3. D1 に行を流す
 *
 * 置き先は `npm run dev` と同じ `apps/web/.wrangler/state`。何度流しても同じ状態になる。
 *
 * Node で直接動かす (型注釈は実行時に落とされる)。`--no-thumbnails` でサムネイルを撮らない。
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SAMPLE_SKETCHES, SAMPLE_STUDIO } from "./samples/catalog.ts";
import {
  CAPTURE_VIEWPORT,
  sampleObjects,
  sampleSql,
  sampleTemplate,
  sampleThumbnailKey,
  type SampleObject,
} from "./samples/plan.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(ROOT, "apps/web");
const SKETCHES_DIR = join(ROOT, "scripts/samples/sketches");
const P5_FILE = join(ROOT, "node_modules/p5/lib/p5.min.js");
const CONTENT_BUCKET = "p5stage-content";
/** サムネイルを撮る前に動かしておく時間。残像や積み重ねで描画が仕上がる作品があるため。 */
const WARMUP_MS = 2500;

function wrangler(args: readonly string[]): void {
  execFileSync("npx", ["wrangler", ...args, "--local", "--cwd", WEB], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** R2 へまとめて置く (`wrangler r2 bulk put`)。 */
function putObjects(
  work: string,
  name: string,
  contentType: string,
  entries: readonly { readonly key: string; readonly file: string }[]
): void {
  if (entries.length === 0) return;
  const list = join(work, `${name}.json`);
  writeFileSync(list, JSON.stringify(entries));
  wrangler([
    "r2",
    "bulk",
    "put",
    CONTENT_BUCKET,
    "--filename",
    list,
    "--content-type",
    contentType,
  ]);
}

/**
 * 今の版を開いてサムネイルを撮る。撮れた作品の ID と PNG の置き場を返す。
 *
 * 作品は `https://sample.invalid/` に置いたことにして中身を返し、p5.js の CDN は
 * 手元の `node_modules` の同じ版で答える (外へ出ない)。
 */
export async function captureThumbnails(
  work: string,
  current: readonly SampleObject[],
  p5Url: string
): Promise<Map<string, string>> {
  const shots = new Map<string, string>();
  let chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch {
    console.warn("Playwright が無いのでサムネイルを撮らない");
    return shots;
  }

  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.PW_CHROMIUM_EXECUTABLE,
    });
  } catch {
    console.warn(
      "chromium を起動できないのでサムネイルを撮らない (`npx playwright install chromium` で入る)"
    );
    return shots;
  }

  const p5 = readFileSync(P5_FILE, "utf8");
  try {
    const page = await browser.newPage({ viewport: CAPTURE_VIEWPORT });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.href === p5Url) {
        await route.fulfill({ body: p5, contentType: "text/javascript" });
        return;
      }
      const object = current.find(
        (o) =>
          url.pathname.startsWith(`/${o.sketchId}/`) &&
          url.host === "sample.invalid"
      );
      const name = url.pathname.split("/").pop() || "index.html";
      const body = object?.files[name];
      if (body === undefined) {
        await route.fulfill({ status: 404, body: "" });
        return;
      }
      const type = name.endsWith(".html")
        ? "text/html"
        : name.endsWith(".css")
          ? "text/css"
          : "text/javascript";
      await route.fulfill({ body, contentType: type });
    });

    for (const object of current) {
      await page.goto(`https://sample.invalid/${object.sketchId}/index.html`);
      await page.waitForTimeout(WARMUP_MS);
      const file = join(work, `${object.sketchId}.png`);
      await page.screenshot({ path: file });
      shots.set(object.sketchId, file);
      process.stdout.write(".");
    }
    process.stdout.write("\n");
  } finally {
    await browser.close();
  }
  return shots;
}

async function main(): Promise<void> {
  const withThumbnails = !process.argv.includes("--no-thumbnails");
  const shared = JSON.parse(
    readFileSync(join(ROOT, "packages/shared/package.json"), "utf8")
  ) as { devDependencies: { p5: string } };
  const p5Version = shared.devDependencies.p5;
  const template = sampleTemplate(p5Version);
  const objects = sampleObjects(template, (file) =>
    readFileSync(join(SKETCHES_DIR, file), "utf8")
  );

  const work = mkdtempSync(join(tmpdir(), "p5stage-samples-"));
  try {
    console.log(
      `作品 ${SAMPLE_SKETCHES.length} 点 (${objects.length} 版) の中身を R2 へ置く`
    );
    putObjects(
      work,
      "content",
      "application/json",
      objects.map((object, index) => {
        const file = join(work, `content-${index}.json`);
        writeFileSync(file, JSON.stringify(object.files));
        return { key: `gists/${object.gistId}/${object.revision}.json`, file };
      })
    );

    // 今の版 (各作品の最後の版) だけを撮る。
    const current = SAMPLE_SKETCHES.map((sketch) => {
      const own = objects.filter((o) => o.sketchId === sketch.id);
      return own[own.length - 1] as SampleObject;
    });
    let shots = new Map<string, string>();
    if (withThumbnails) {
      console.log("サムネイルを撮る");
      shots = await captureThumbnails(
        work,
        current,
        `https://cdn.jsdelivr.net/npm/p5@${p5Version}/lib/p5.min.js`
      );
      putObjects(
        work,
        "thumbs",
        "image/png",
        current
          .filter((o) => shots.has(o.sketchId))
          .map((o) => ({
            key: sampleThumbnailKey(o),
            file: shots.get(o.sketchId) as string,
          }))
      );
    }

    console.log("D1 に行を流す");
    const sqlFile = join(work, "samples.sql");
    writeFileSync(sqlFile, sampleSql(Date.now(), new Set(shots.keys())));
    wrangler(["d1", "execute", "p5stage", "--file", sqlFile]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const origin = "http://localhost:4321";
  console.log(`
サンプル作品を置いた。npm run dev と npm run dev:preview を起動して開く:
  ${origin}/explore
  ${origin}/@p5stage-sample-hana
  ${origin}/@p5stage-sample-hana/SampleBounce0001   (履歴・派生・ライセンス)
  ${origin}/studios/${SAMPLE_STUDIO.id}/join/${SAMPLE_STUDIO.inviteToken}   (スタジオの招待 URL)`);
}

if (import.meta.main) await main();
