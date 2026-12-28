/**
 * 画面の証跡 (`@shots`)。**何も検証しない**、人が見るための画像を吐くだけ。
 *
 * ここがある理由は、**web (本体) の PR プレビュー URL が出せない**こと。
 * `p5stage-web` はライブ同期の Durable Object (ADR 0017) を持ち、Cloudflare は
 * DO を実装した Worker にプレビュー URL を発行しない。つまり PR で「触って
 * 確かめる」道が無い。代わりに**同じ画面を CI で撮って PR に貼る**
 * (上げ先は Gyazo — .github/workflows/ci.yml)。
 *
 * 撮るのは「PR で見たいもの」だけに絞る。PR コメントに縦に並ぶので、増やすほど
 * 読み飛ばされる。検証は他の spec が受け持つので、ここでは待ち合わせ以上のことを
 * しない (`expect` は「撮る前に着いているか」を見るためだけに使う)。
 *
 * **動きは録画からアニメーション WebP を作る** (#297)。静止画では正誤が分からない場面
 * (ホバーで動き出す・切り替わる など) は、下の「動きの証跡」に場面を足す。Playwright の
 * 録画 (webm) を `ffmpeg` で切り出して連番にし、`img2webp` で束ねる。静止画と同じ
 * `SHOTS` に載せるので、上げ方・貼り方は静止画と変わらない。
 *
 * **場面は `e2e/screenshots/` の領域ごとのファイルに書く** (#1091)。1 つのファイルに全員が
 * 足すと、画面を触る PR 同士がここで衝突する。領域のファイルの `SHOTS` に画像の名前と説明を、
 * `scenes` にテストを足す (`test` は `e2e/screenshots/steady.ts` のものを使う。時刻と乱数を固定する)。当たる領域が無ければファイルを足して下の `AREAS` に並べる。
 *
 * - **並び順と文言は `SHOTS` が正本**。PR へ貼るのは CI だが、何を撮ったかを知っているのは
 *   こちらなので、対応表を workflow 側に持たせない (二重管理になり、片方だけ直る)。
 *   実際に撮れたかどうかは CI がファイルの有無で見る。PR に貼る順は `AREAS` の順、
 *   その中は `SHOTS` の順。足すときは末尾でなく、見せたい位置に挟めばよい
 * - ファイル名は場面の名前だけにする (頭に通し番号を振らない — #368)。番号を振ると
 *   並行する PR が同じ「次の番号」を取り合ってぶつかる
 *
 * 普段の E2E からは `grepInvert` で外してある (playwright.config.ts)。
 * 手元で見たいときは `npm run shots` (動きの証跡には `ffmpeg` と `img2webp` が要る。
 * 無ければ動きだけを省く)。
 */

import { mkdirSync, writeFileSync } from "node:fs";

import { test } from "@playwright/test";

import { OUT } from "./screenshots/capture";
import { cast } from "./screenshots/cast";
import { design } from "./screenshots/design";
import { editor } from "./screenshots/editor";
import { lists } from "./screenshots/lists";
import { live } from "./screenshots/live";
import { site } from "./screenshots/site";
import { sketch } from "./screenshots/sketch";
import { stages } from "./screenshots/stages";
import { studio } from "./screenshots/studio";

/** PR に貼る順。 */
const AREAS = [editor, stages, cast, sketch, lists, studio, live, design, site];

const SHOTS = AREAS.flatMap((area) => area.shots);

// 同じ名前を 2 つの領域が使うと、後から撮った方が黙って上書きする。
const duplicated = SHOTS.map((shot) => shot.file).filter(
  (file, index, files) => files.indexOf(file) !== index
);
if (duplicated.length > 0) {
  throw new Error(`画像の名前が重なっています: ${duplicated.join(", ")}`);
}

test.describe("画面の証跡 @shots", () => {
  test.beforeAll(() => {
    mkdirSync(OUT, { recursive: true });
    // 撮る前に書く。**撮れなかった画面があっても対応表は残す** — CI 側は
    // ファイルの有無で検出するので、欠けた分は黙って落ちる。
    writeFileSync(`${OUT}/manifest.json`, JSON.stringify(SHOTS, null, 2));
  });

  for (const area of AREAS) area.scenes();
});
