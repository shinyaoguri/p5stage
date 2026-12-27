/**
 * 画面の証跡 (`e2e/screenshots.spec.ts`) の場面が共有する道具。
 * 場面そのものは同じディレクトリの領域ごとのファイルに書く (#1091)。
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";

import { test, type Page, type TestInfo } from "@playwright/test";

import { wakeSketchCards } from "../helpers";

/** 置き場。gitignore 済み (リポジトリに画像はコミットしない)。 */
export const OUT = "e2e/shots";

/** 撮る画像 1 枚と、PR に貼るときの説明。 */
export interface Shot {
  readonly file: string;
  readonly caption: string;
}

/** 領域 1 つ分。`scenes` を呼ぶと、その領域のテストが宣言される。 */
export interface ShotArea {
  readonly shots: readonly Shot[];
  readonly scenes: () => void;
}

/** 種として置いてある公開作品 (e2e/seed.sql)。 */
export const SEED_AUTHOR = "e2e-author";
export const SEED_SKETCH = "E2EPublicSketch0";
/** 種の、他人の公開作品 (#289)。 */
export const FOREIGN_SKETCH = "E2EForeignSkt001";

/**
 * 動きが落ち着くのを待つ。
 *
 * スケッチは描き続けるので**完全に止まることは無い**。ここで待つのは
 * 「パネルが出入りするアニメーション」の方で、着いた後の描画の揺れは証跡として
 * 問題ない。
 *
 * `ignore` は待たない動きの持ち主 (CSS セレクタ)。動き終わると消える要素
 * (届いたリアクションの吹き出し — `animationend` で外れる) を待つと、撮りたい姿が
 * 消えてから撮ることになる (#514)。点滅と同じく待つ対象から外す。
 */
export async function settle(
  page: Page,
  { ignore }: { readonly ignore?: string } = {}
): Promise<void> {
  await page.waitForTimeout(600);
  // 出現の動き (#416) は 880ms から項目の数だけ延びる (ダイアログはその半分 — #471)。開いた直後に撮ると途中の姿が
  // 写るので、有限の動きが終わるまで待つ (点滅のような終わらない動きは待たない)。
  // 撮ることが本題なので、待ち切れなくても撮って進む。
  await page
    .waitForFunction(
      (ignoreSelector) =>
        document.getAnimations().every((animation) => {
          if (animation.playState !== "running") return true;
          if (animation.effect?.getComputedTiming().endTime === Infinity) {
            return true;
          }
          const target =
            animation.effect instanceof KeyframeEffect
              ? animation.effect.target
              : null;
          if (ignoreSelector === null || target === null) return false;
          // 書き損じたセレクタで投げると、下の catch に呑まれて待たずに撮ることになる。
          // 投げずに「外さない」(待つ) 側へ倒す。
          try {
            return target.matches(ignoreSelector);
          } catch {
            return false;
          }
        }),
      ignore ?? null,
      { timeout: 5000 }
    )
    .catch(() => undefined);
}

/**
 * 作品ページの版と反応の札を出したまま撮る (#505)。札は手を動かした時だけ出て、
 * しばらくで消えるので、出してからポインタを札に乗せておく (乗っている間は消えない)。
 */
export async function holdSketchCards(page: Page): Promise<void> {
  await wakeSketchCards(page);
  await page.locator("#sketch-scrub").hover({ position: { x: 8, y: 8 } });
}

/** 動きの証跡を録る画面の大きさ。録画もこの大きさで撮り、切り出しの座標をそろえる。 */
export const MOTION_VIEWPORT = { width: 1280, height: 800 } as const;
/** 動きの証跡のコマ数と幅の上限 (gyazo-capture の目安: 幅 720 / 15fps)。 */
const MOTION_FPS = 15;
const MOTION_MAX_WIDTH = 720;
/**
 * 動きの証跡の大きさの目安。Gyazo の上限より先に GitHub の camo が詰まる
 * (5MB 超で 404、その手前でも途中で切られる)。超えたら可逆の枠内で丸め直す。
 */
const MOTION_MAX_BYTES = 4 * 1024 * 1024;
/**
 * ほとんど変わらないコマを、最後に残したコマの写しに置き換える (コマ数は後ろの `fps` が戻す)。
 *
 * 録画 (VP8) は止まった画面でも圧縮のノイズで毎コマ少しずつ違う。可逆の符号化はそれを
 * 全部抱えるので、止まっている時間が長い場面ほど無駄に重く、遅くなる (#1245)。
 * 置き換えるのは、どの 8×8 の区画も平均 4/255 以下、99% の区画は 2/255 以下しか
 * 変わらないコマだけ。既定のしきい値は淡いホバーの変化まで捨てうるので使わない。
 */
const DROP_STILL_FRAMES = "mpdecimate=hi=64*4:lo=64*2:frac=0.01";
/** 切り出す範囲の、対象の周りの余白 (px)。 */
export const MOTION_PADDING = 16;

function hasCommand(name: string): boolean {
  return spawnSync(name, ["-h"], { stdio: "ignore" }).error === undefined;
}

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, args, {
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} が失敗しました (${result.status}): ${result.stderr?.toString() ?? ""}`
    );
  }
}

/**
 * 録画を閉じて、アニメーション WebP として `OUT` へ書く。
 *
 * - `from` … 録画の頭からの秒数。ここから後ろだけを使う (読み込みを映さない)
 * - `clip` … 切り出す範囲 (CSS px。録画とビューポートの大きさをそろえて 1:1)
 *
 * **WebP は可逆で束ねる** (`img2webp` の既定)。`-mixed` / `-lossy` は使わない —
 * 非可逆の段差は描画の不具合と見分けがつかない。大きすぎるときだけ
 * `-near_lossless` (可逆の枠内での丸め) でやり直す。
 *
 * `ffmpeg` か `img2webp` が無ければ注記を残して作らない。CI はファイルの有無で
 * 検出するので、静止画だけが貼られる。
 */
async function saveMotion(
  page: Page,
  testInfo: TestInfo,
  {
    file,
    from,
    clip,
  }: {
    file: string;
    from: number;
    clip: { x: number; y: number; width: number; height: number };
  }
): Promise<void> {
  const video = page.video();
  if (video === null) {
    throw new Error("録画が有効になっていません (コンテキストの recordVideo)");
  }
  const viewport = page.viewportSize() ?? MOTION_VIEWPORT;
  // 録画はページを閉じるまで書き終わらない。
  await page.close();
  // 同じ試験で切り出す複数の動画は長さも寸法も違う。先の動画の末尾のコマを混ぜない。
  const webm = testInfo.outputPath(file + ".webm");
  await video.saveAs(webm);

  const missing = ["ffmpeg", "img2webp"].filter((name) => !hasCommand(name));
  if (missing.length > 0) {
    const description = `${file} は作りません (${missing.join(" と ")} が見つからない)`;
    testInfo.annotations.push({ type: "notice", description });
    console.warn(`::notice::${description}`);
    return;
  }

  const left = Math.max(0, Math.floor(clip.x - MOTION_PADDING));
  const top = Math.max(0, Math.floor(clip.y - MOTION_PADDING));
  const width =
    Math.min(viewport.width, Math.ceil(clip.x + clip.width + MOTION_PADDING)) -
    left;
  const height =
    Math.min(
      viewport.height,
      Math.ceil(clip.y + clip.height + MOTION_PADDING)
    ) - top;
  const frames = testInfo.outputPath("frames", file);
  mkdirSync(frames, { recursive: true });
  run("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-ss",
    from.toFixed(2),
    "-i",
    webm,
    "-vf",
    [
      `crop=${width}:${height}:${left}:${top}`,
      DROP_STILL_FRAMES,
      `fps=${MOTION_FPS}`,
      `scale='min(${MOTION_MAX_WIDTH},iw)':-2:flags=lanczos`,
    ].join(","),
    `${frames}/f.%04d.png`,
  ]);
  const pngs = readdirSync(frames)
    .filter((name) => name.endsWith(".png"))
    .sort()
    .map((name) => `${frames}/${name}`);
  if (pngs.length < 2) {
    throw new Error(
      `${file}: 録画からコマが取れませんでした (${pngs.length} 枚)`
    );
  }

  const out = `${OUT}/${file}`;
  const delay = String(Math.round(1000 / MOTION_FPS));
  // 時間はコマ数にほぼ比例し、場面の操作より長くかかりうる。どちらが上限を使ったのかを
  // トレースから読めるよう、段として残す (#1245)。
  const bundle = (label: string, ...options: string[]): Promise<void> =>
    test.step(`${file}: ${pngs.length} コマを束ねる (${label})`, () =>
      run("img2webp", [
        "-loop",
        "0",
        ...options,
        "-d",
        delay,
        ...pngs,
        "-o",
        out,
      ]));
  await bundle("可逆");
  if (statSync(out).size > MOTION_MAX_BYTES) {
    await bundle("丸めてやり直し", "-near_lossless", "60");
  }
  const size = statSync(out).size;
  if (size > MOTION_MAX_BYTES) {
    console.warn(
      `::warning::${file} が ${size} バイトあり、PR で途中までしか見えないことがあります (場面を短くするか、切り出す範囲を狭める)`
    );
  }
}

/**
 * 領域の `SHOTS` にあるファイル名だけを受け取る `shotPath` と `saveMotion` を作る。
 * 明暗などを組み立てる名前も含め、PR の掲載一覧にない撮影名を型検査で検出する。
 */
export function captureFor<T extends readonly Shot[]>() {
  type ShotFile = T[number]["file"];
  return {
    shotPath: (file: ShotFile): string => `${OUT}/${file}`,
    saveMotion: (
      page: Page,
      testInfo: TestInfo,
      motion: {
        file: ShotFile;
        from: number;
        clip: { x: number; y: number; width: number; height: number };
      }
    ): Promise<void> => saveMotion(page, testInfo, motion),
  };
}

/** 解説 (README.md) の見本 (ADR 1403)。エディタと作品ページで同じものを撮る。 */
export const README_SAMPLE = [
  "# 潮目は、2 つの色の足し算でできている",
  "",
  "8px ごとの四角に、**横の位置**で赤、**縦の位置**で緑を足しています。",
  "",
  "```js",
  "// 端から端までを 0〜255 に写す",
  "fill((x * 255) / width, (y * 255) / height, 60);",
  "```",
  "",
  "## やってみよう",
  "",
  "- `60` を `220` に変えて、青を強くする",
  "- 8px を 32px に変えて、粗くする",
].join("\n");
