/**
 * cast の試作 (#521) を、ブラウザ × 作品 × 読む側の置き場の全組み合わせで自動で測る。
 *
 * 測ること (構成の説明は server.ts):
 *
 * 1. 作品の canvas を `texImage2D` に渡せるか (例外が出ないか)
 * 2. 読み戻した色が、作品が直近に塗った色と合うか (合う割合・真っ黒だった割合)
 * 3. 1920x1080 の canvas を 1 回テクスチャに上げるのに何 ms かかるか (中央値)
 *
 * 使い方: `node scripts/spikes/cast-canvas-texture/measure.ts [chromium|chrome|webkit ...]`
 * WebKit は `npx playwright install webkit` が先に要る。`chrome` は手元の Google Chrome を使う。
 */
import {
  chromium,
  webkit,
  type Browser,
  type Frame,
  type Page,
} from "playwright";

import {
  castUrl,
  MODES,
  PLACES,
  startServers,
  type Mode,
  type Place,
} from "./server.ts";

const BROWSERS: Record<string, () => Promise<Browser>> = {
  chromium: () => chromium.launch({ channel: "chromium" }),
  chrome: () => chromium.launch({ channel: "chrome" }),
  webkit: () => webkit.launch(),
};

/** 作品が動き出してから数え始めるまでと、数える長さ。 */
const WARMUP_MS = 1500;
const SAMPLE_MS = 3000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Result = {
  frames: number;
  match: number;
  black: number;
  error: string | null;
  uploadMs: number[];
};

type Row = { browser: string; mode: Mode; place: Place; result: Result | null };

declare global {
  interface Window {
    __result?: Result;
  }
}

/** 読む側の iframe (`/main?…&sample=1` か `/sampler`) を探す。 */
async function samplerFrame(page: Page, place: Place): Promise<Frame> {
  const path = place === "main" ? "/main" : "/sampler";
  for (let i = 0; i < 50; i += 1) {
    const frame = page.frames().find((f) => new URL(f.url()).pathname === path);
    if (frame) return frame;
    await sleep(100);
  }
  throw new Error(`${path} の iframe が見つからない`);
}

async function measure(
  page: Page,
  mode: Mode,
  place: Place
): Promise<Result | null> {
  await page.goto(castUrl(mode, place));
  let target = page;
  if (place === "popup") {
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      page.click("#open"),
    ]);
    await popup.waitForLoadState();
    target = popup;
  }
  const frame = await samplerFrame(target, place);
  await sleep(WARMUP_MS);
  await frame.evaluate(() => {
    const r = window.__result;
    if (r) Object.assign(r, { frames: 0, match: 0, black: 0, uploadMs: [] });
  });
  await sleep(SAMPLE_MS);
  return frame.evaluate(() => window.__result ?? null);
}

const median = (xs: number[]) => {
  if (xs.length === 0) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? NaN;
};

const names = process.argv.slice(2);
const targets = names.length > 0 ? names : Object.keys(BROWSERS);
const close = await startServers();
const rows: Row[] = [];
try {
  for (const name of targets) {
    const launch = BROWSERS[name];
    if (!launch) throw new Error(`知らないブラウザ: ${name}`);
    const browser = await launch();
    try {
      for (const place of PLACES) {
        for (const mode of MODES) {
          const context = await browser.newContext();
          try {
            const page = await context.newPage();
            rows.push({
              browser: name,
              mode,
              place,
              result: await measure(page, mode, place),
            });
          } finally {
            await context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await close();
}

console.log(`\n対象: ${targets.join(", ")} (数えた長さ ${SAMPLE_MS} ms)\n`);
console.log(
  "| ブラウザ | 読む側 | 作品 | 読めたフレーム | 色が合う | 真っ黒 | 上げる時間 (中央値) | 例外 |"
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
const pct = (n: number, d: number) =>
  d === 0 ? "—" : `${Math.round((n / d) * 100)}%`;
for (const { browser, mode, place, result: r } of rows) {
  if (!r) {
    console.log(
      `| ${browser} | ${place} | ${mode} | — | — | — | — | 読む側が動いていない |`
    );
    continue;
  }
  const up = median(r.uploadMs);
  console.log(
    `| ${browser} | ${place} | ${mode} | ${r.frames} | ${pct(r.match, r.frames)} | ${pct(r.black, r.frames)} | ${Number.isNaN(up) ? "—" : `${up.toFixed(2)} ms`} | ${r.error ?? ""} |`
  );
}
