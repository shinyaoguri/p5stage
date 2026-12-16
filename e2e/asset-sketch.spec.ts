/**
 * 通しの E2E (Phase 3-6) — **p5 が実際にアセットを読む**。
 *
 * Phase 3 の完了条件は「画像・3D モデルを使う作品が保存・閲覧まで通る」で、
 * ここがその最後の 1 本。他のアセット系 spec との違いは、**p5 の API
 * (`loadImage` / `loadModel`) を通ること**にある。
 *
 * - `assets.spec.ts` — 受け口と配信 (`/a/<sha256>/<name>`) と、素の `<img src>` /
 *   `new Image()` への代入までを見る。p5 は登場しない
 * - `asset-panel.spec.ts` — 持ち込みの UI と `assets.json` への書き戻しを見る
 * - ここ — 持ち込んだアセットを **p5 が読んで描く**ところまでを、エディタと
 *   作品ページの両方で見る
 *
 * 3-3 の実装は p5 の中身を読んだ上で組んである (GIF 判定の `fetch` の後に
 * `img.src` へ元のパスを渡す / `loadModel` はパスの末尾 4 文字で形式を決める —
 * ADR 0014)。**その前提が崩れたことは、p5 を実際に通さないと分からない。**
 *
 * 形式ごとに p5 の読み込み経路が違うので、**経路ごとに 1 本ずつ**置く (#621)。
 * p5 2.4 の実装で確かめた経路は次のとおり。
 *
 * - PNG — `loadImage` が `fetch(Request)` して Blob から `Image` を作る
 *   (WebP / JPEG も同じ経路なので、ここでは重ねない)
 * - GIF — 同じく `fetch` するが、**`Image` を通さず p5 が自前でデコードする**
 * - OBJ — `loadModel`。形式は**パスの末尾 4 文字**で決まる
 * - STL — 同じ `loadModel` だが、テキストではなくバイト列で取って別のパーサに通す
 * - glTF / GLB — p5 本体は読まない (`.obj` / `.stl` 以外は `.obj` として扱う)。
 *   描かれない代わりに、実行環境がコンソールへ警告を出すことを見る (#623)
 * - JSON / TXT / CSV — `loadJSON` / `loadStrings` / `loadTable`。どれも `fetch`
 * - TTF — `loadFont` が HEAD の `fetch` で種類を見てから、`loadBytes` (`fetch`) で
 *   読んだバイト列を `FontFace` に渡す
 * - WAV — `createAudio` が `<source>` を作り、`setAttribute("src")` で指す
 *   (`loadSound` は p5.sound の持ち物で、p5 本体には無い)
 *
 * 確認は**画素**で行う。「読めた」ではなく「正しい中身が正しい向きで描かれた」まで
 * 見たいのと、canvas から画素を読めること自体が配信の CORS
 * (`Access-Control-Allow-Origin: *`) が効いていることの確認になるため
 * (taint された canvas は読めない)。
 *
 * 過去リビジョン再現は `asset-gc.spec.ts`「一度でも保存した作品が使った実体は、
 * 外して手放した後も残る」が blob 側で見ている (旧リビジョンを描き直す UI は
 * Phase 4)。ここでは重ねない。
 *
 * ローカルの D1 / R2 は `--persist-to` で実行をまたいで残る。中身が同じなら sha256 も
 * 同じで「まだ無い」状態を作れないため、**持ち込む中身は毎回変える**。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  closeAssets,
  assetRow,
  consoleLines,
  consolePanel,
  login,
  openAssets,
  openEditor,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";

/** 2x1 の PNG。左が赤 (255,0,0)・右が青 (0,0,255)。 */
const DOT_PNG = readFileSync(
  fileURLToPath(new URL("fixtures/dot.png", import.meta.url))
);

/** 一辺 1 の立方体 (原点中心)。 */
const CUBE_OBJ = readFileSync(
  fileURLToPath(new URL("fixtures/cube.obj", import.meta.url)),
  "utf8"
);

/** `cube.obj` と同じ立方体のバイナリ STL。先頭 80 バイトは自由に書けるヘッダ。 */
const CUBE_STL = readFileSync(
  fileURLToPath(new URL("fixtures/cube.stl", import.meta.url))
);

/**
 * 2x1 の GIF。左が赤・右が青 (`dot.png` と同じ絵)。
 *
 * 2 色のパレットと、LZW で 2 画素だけを書いた手組みのバイト列
 * (clear・0・1・end を 3 ビットずつ)。
 */
const DOT_GIF = readFileSync(
  fileURLToPath(new URL("fixtures/dot.gif", import.meta.url))
);

/**
 * 検査用のフォント。`A` の 1 グリフだけを持ち、その字形は **em の全面を覆う四角**。
 *
 * 普通のフォントの `A` では、描けたかどうかを画素で言い切れない (どこが塗られるかが
 * 書体で変わり、読めずに既定の書体へ落ちても一部は塗られる)。全面の四角なら、
 * 字の枠の**隅**まで塗られていることで「このフォントで描かれた」と言える。
 * fontTools の FontBuilder で作った (unitsPerEm 1000・ascent 800・descent -200)。
 */
const BOX_TTF = readFileSync(
  fileURLToPath(new URL("fixtures/box.ttf", import.meta.url))
);

/** 画素 1 つ (RGBA)。 */
type Pixel = [number, number, number, number];

const RED: Pixel = [255, 0, 0, 255];
const BLUE: Pixel = [0, 0, 255, 255];
const GREEN: Pixel = [0, 255, 0, 255];
const BLACK: Pixel = [0, 0, 0, 255];

interface Upload {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

/**
 * 毎回違う中身の PNG。
 *
 * 種の PNG の**後ろ**に乱数を足す。PNG の復号は `IEND` で終わるので画像としては
 * そのまま読め (画素の確認に要る)、鍵だけが毎回変わる。
 */
function pngUpload(): Upload {
  return {
    name: "cat.png",
    mimeType: "image/png",
    buffer: Buffer.concat([DOT_PNG, randomBytes(16)]),
  };
}

/** 毎回違う中身の OBJ。テキストなので、乱数はコメント行で足せる。 */
function objUpload(): Upload {
  return {
    name: "cube.obj",
    mimeType: "model/obj",
    buffer: Buffer.from(`${CUBE_OBJ}# ${randomUUID()}\n`, "utf8"),
  };
}

/** 毎回違う中身の STL。乱数はヘッダの後ろ寄り (`solid` を探される先頭を避ける) に置く。 */
function stlUpload(): Upload {
  const buffer = Buffer.from(CUBE_STL);
  randomBytes(16).copy(buffer, 64);
  return { name: "cube.stl", mimeType: "model/stl", buffer };
}

/** 毎回違う中身の GLB。p5 は読まないので、署名だけ本物にしてある。 */
function glbUpload(): Upload {
  return {
    name: "scene.glb",
    mimeType: "model/gltf-binary",
    buffer: Buffer.from(`glTF ${randomUUID()}`, "utf8"),
  };
}

/**
 * 毎回違う中身の GIF。
 *
 * PNG と違って末尾には足さず、**終端 (`0x3B`) の手前にコメント拡張**として乱数を
 * 挟む。GIF の正規の置き場なので、デコーダの寛容さに頼らずに済む。
 */
function gifUpload(): Upload {
  const nonce = randomBytes(16);
  const comment = Buffer.concat([
    Buffer.from([0x21, 0xfe, nonce.length]),
    nonce,
    Buffer.from([0x00]),
  ]);
  return {
    name: "cat.gif",
    mimeType: "image/gif",
    buffer: Buffer.concat([
      DOT_GIF.subarray(0, -1),
      comment,
      DOT_GIF.subarray(-1),
    ]),
  };
}

/**
 * データの 3 形式。それぞれが**別の色**を持ち、スケッチはそれで 3 本の帯を塗る。
 *
 * 色を形式ごとに変えるのは、どれか 1 つが読めずに別の値で塗られたときに、
 * どれが落ちたかを画素から言えるようにするため。乱数は値の邪魔をしない場所に置く。
 */
function dataUploads(): Upload[] {
  const nonce = randomUUID();
  return [
    {
      name: "color.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ rgb: [255, 0, 0], nonce }), "utf8"),
    },
    {
      name: "color.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(`0 255 0\n${nonce}\n`, "utf8"),
    },
    {
      name: "color.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`0,0,255,${nonce}\n`, "utf8"),
    },
  ];
}

/**
 * 毎回違う中身の TTF。
 *
 * テーブルはヘッダの表が位置で指すので、**末尾に足したバイトはどのテーブルにも
 * 属さない**。p5 の解析 (Typr) もブラウザの検査 (OTS) も読み飛ばす。
 */
function ttfUpload(): Upload {
  return {
    name: "box.ttf",
    mimeType: "font/ttf",
    buffer: Buffer.concat([BOX_TTF, randomBytes(16)]),
  };
}

/** WAV の長さ (秒)。メタデータが取れたかを、この値と突き合わせて見る。 */
const TONE_SECONDS = 0.5;

/**
 * 毎回違う中身の WAV (8kHz・モノラル・16 ビット)。
 *
 * **標本そのものを乱数にする** — 聞かせるものではないので雑音でよく、長さは
 * ヘッダで決まるので中身が変わっても {@link TONE_SECONDS} のまま。
 */
function wavUpload(): Upload {
  const sampleRate = 8000;
  const samples = randomBytes(sampleRate * TONE_SECONDS * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // fmt チャンクの長さ
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // チャンネル数
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // バイト / 秒
  header.writeUInt16LE(2, 32); // ブロックの大きさ
  header.writeUInt16LE(16, 34); // 標本のビット数
  header.write("data", 36, "ascii");
  header.writeUInt32LE(samples.length, 40);
  return {
    name: "tone.wav",
    mimeType: "audio/wav",
    buffer: Buffer.concat([header, samples]),
  };
}

/** 画面から持ち込む (`asset-panel.spec.ts` と同じ道)。 */
async function bringIn(page: Page, upload: Upload): Promise<void> {
  await openAssets(page);
  await page.locator("#assets-picker").setInputFiles(upload);
  await expect(assetRow(page, upload.name)).toBeVisible();
  await closeAssets(page);
}

/**
 * スケッチが描いた canvas から画素を読む。
 *
 * 位置は**画素数ではなく比率**で指定する。p5 は `pixelDensity` の分だけ実体を
 * 大きく持つので、比率で指しておけば密度が変わっても同じ場所を指せる。
 *
 * WEBGL では原点が左下 (`readPixels`) で 2D は左上。**上下の対称な場所だけを
 * 指す**ことで、呼ぶ側がその違いを気にせずに済む形にしてある。
 *
 * 中身のあるスケッチ文書が見つからないうちは null (ランナーはダブルバッファで、
 * 表に出ていない側は空になっている)。**読めなかった理由は文字列で返す** — 配信の
 * CORS が落ちると canvas が taint されて `getImageData` が投げるので、それを
 * 「まだ描かれていない」と混ぜると、待ち時間切れの形でしか気付けなくなる。
 */
async function readPixels(
  page: Page,
  points: readonly (readonly [number, number])[]
): Promise<Pixel[] | string | null> {
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    try {
      const pixels = await frame.evaluate((spots) => {
        const canvas = document.querySelector("canvas");
        if (canvas === null) return null;

        const at = (ratioX: number, ratioY: number): [number, number] => [
          Math.floor(canvas.width * ratioX),
          Math.floor(canvas.height * ratioY),
        ];

        try {
          // 2D の canvas に webgl を、その逆を訊くと null が返る (例外にはならない)。
          const flat = canvas.getContext("2d");
          if (flat !== null) {
            return spots.map(([ratioX, ratioY]) => {
              const [x, y] = at(ratioX, ratioY);
              return Array.from(flat.getImageData(x, y, 1, 1).data);
            });
          }

          const gl = (canvas.getContext("webgl2") ??
            canvas.getContext("webgl")) as WebGLRenderingContext | null;
          if (gl === null) return null;
          return spots.map(([ratioX, ratioY]) => {
            const [x, y] = at(ratioX, ratioY);
            const out = new Uint8Array(4);
            gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
            return Array.from(out);
          });
        } catch (error) {
          return String(error);
        }
      }, points);
      if (pixels !== null) return pixels as Pixel[] | string;
    } catch {
      // 差し替えの途中でフレームが外れた。次の呼び出しで見直す。
    }
  }
  return null;
}

/**
 * 画像を読むスケッチ (Monaco の自動閉じと喧嘩しないよう 1 行で書く)。
 *
 * p5 2.x の書き方 (`async setup()` + `await`)。2.x は `preload()` を廃した
 * (既定テンプレートの版 — ADR 0030)。
 */
const IMAGE_SKETCH =
  "let sketchImage; async function setup(){ createCanvas(120,120); noSmooth(); noLoop();" +
  ' sketchImage = await loadImage("cat.png"); }' +
  " function draw(){ background(0); image(sketchImage,0,0,width,height); }";

/**
 * 3D モデルを読むスケッチ。
 *
 * 色は `fill()` で置く。**`normalMaterial()` は使えない** — p5 の OBJ パーサは
 * `vn` を持たないファイルに法線を計算せず、零ベクトルのまま残すので、面が真っ黒に
 * なる (実測。種に `vn` を足す手もあるが、確かめたいのは配信であって陰影ではない)。
 */
const MODEL_SKETCH =
  "let sketchModel; async function setup(){ createCanvas(120,120,WEBGL); noLoop();" +
  ' sketchModel = await loadModel("cube.obj"); }' +
  " function draw(){ background(0); noStroke(); fill(0,255,0); scale(45); model(sketchModel); }";

/** STL を読むスケッチ。描き方は {@link MODEL_SKETCH} と同じで、読む名前だけが違う。 */
const STL_SKETCH = MODEL_SKETCH.replace("cube.obj", "cube.stl");

/**
 * GLB を `loadModel` に渡すスケッチ。**p5 の 2 つの書き方の両方**で渡し、それぞれ
 * 読み終えたことを出す (警告だけで、作品の動きは止まらないことの確かめ)。
 */
const GLTF_GLOBAL_SKETCH =
  "async function setup(){ createCanvas(120,120,WEBGL); noLoop();" +
  ' await loadModel("scene.glb"); console.log("global:done"); }';
const GLTF_INSTANCE_SKETCH =
  "new p5((p) => { p.setup = async () => { p.createCanvas(120,120,p.WEBGL); p.noLoop();" +
  ' await p.loadModel("scene.glb"); console.log("instance:done"); }; });';

/** 画像スケッチを見る位置 — 左寄り・右寄り (縦は中央)。 */
const IMAGE_POINTS = [
  [0.2, 0.5],
  [0.8, 0.5],
] as const;

/** モデルスケッチを見る位置 — 中央 (立方体) と隅 (背景)。 */
const MODEL_POINTS = [
  [0.5, 0.5],
  [0.05, 0.05],
] as const;

/** GIF を読むスケッチ。描き方は {@link IMAGE_SKETCH} と同じで、読む名前だけが違う。 */
const GIF_SKETCH =
  "let sketchImage; async function setup(){ createCanvas(120,120); noSmooth(); noLoop();" +
  ' sketchImage = await loadImage("cat.gif"); }' +
  " function draw(){ background(0); image(sketchImage,0,0,width,height); }";

/** データの 3 形式を読み、左から JSON・TXT・CSV の色で帯を塗るスケッチ。 */
const DATA_SKETCH =
  "let fromJson, fromText, fromTable; async function setup(){ createCanvas(120,120); noLoop();" +
  ' fromJson = await loadJSON("color.json");' +
  ' fromText = await loadStrings("color.txt");' +
  ' fromTable = await loadTable("color.csv"); }' +
  " function draw(){ background(0); noStroke();" +
  " fill(fromJson.rgb[0],fromJson.rgb[1],fromJson.rgb[2]); rect(0,0,40,120);" +
  ' let parts = fromText[0].split(" ").map(Number); fill(parts[0],parts[1],parts[2]); rect(40,0,40,120);' +
  " fill(fromTable.getNum(0,0),fromTable.getNum(0,1),fromTable.getNum(0,2)); rect(80,0,40,120); }";

/**
 * フォントを読んで `A` を 1 字描くスケッチ。
 *
 * 字の大きさは 100 で、中央に置く。検査用フォントの `A` は em の全面の四角なので、
 * canvas の中央付近は 100 四方にわたって赤くなる。
 */
const FONT_SKETCH =
  "let sketchFont; async function setup(){ createCanvas(120,120); noSmooth(); noLoop();" +
  ' sketchFont = await loadFont("box.ttf"); }' +
  " function draw(){ background(0); noStroke(); fill(255,0,0); textFont(sketchFont); textSize(100);" +
  ' textAlign(CENTER,CENTER); text("A",60,60); }';

/** 音声を読むスケッチ。音は鳴らさず、要素を作るだけ (メタデータは自動で読まれる)。 */
const AUDIO_SKETCH =
  'function setup(){ createCanvas(120,120); createAudio("tone.wav"); }';

/** データスケッチを見る位置 — 左・中・右の帯の中ほど。 */
const DATA_POINTS = [
  [0.15, 0.5],
  [0.5, 0.5],
  [0.85, 0.5],
] as const;

/**
 * フォントスケッチを見る位置 — 字の枠の左上寄り・右下寄りと、canvas の隅。
 *
 * 普通の書体の `A` は左上と右下がどちらも空白なので、**この 2 点が両方塗られて
 * いる**ことが検査用フォントで描かれた証拠になる (既定の書体へ落ちれば黒のまま)。
 */
const FONT_POINTS = [
  [0.25, 0.3],
  [0.75, 0.7],
  [0.02, 0.02],
] as const;

/**
 * スケッチが作った `<audio>` のメタデータから長さを読む。
 *
 * まだ要素が無いか、メタデータが届いていなければ null。**読み込みが失敗した
 * ときは理由を文字列で返す** ({@link readPixels} と同じ理由 — 待ち時間切れの形で
 * 気付くのを避ける)。`<source>` の失敗は要素の `error` に載らないので、
 * `networkState` が NO_SOURCE (3) になったことで見る。
 */
async function readAudioDuration(page: Page): Promise<number | string | null> {
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    try {
      const state = await frame.evaluate(() => {
        const audio = document.querySelector("audio");
        if (audio === null) return null;
        if (audio.error !== null) return `error ${audio.error.code}`;
        if (audio.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) {
          const source = audio.querySelector("source");
          return `no source (${source?.getAttribute("src") ?? "なし"})`;
        }
        if (audio.readyState < HTMLMediaElement.HAVE_METADATA) return null;
        return audio.duration;
      });
      if (state !== null) return state;
    } catch {
      // 差し替えの途中でフレームが外れた。次の呼び出しで見直す。
    }
  }
  return null;
}

/**
 * 持ち込んで書いたスケッチを、エディタと作品ページの両方で読ませる。
 *
 * 形式ごとに違うのは「何を持ち込み、何を書き、何を見るか」だけで、道筋は同じ
 * (持ち込み → 実行 → 確かめ → 保存 → 閲覧者として確かめ)。
 */
async function roundTrip(
  browser: Browser,
  page: Page,
  options: {
    readonly uploads: readonly Upload[];
    readonly code: string;
    readonly title: string;
    readonly check: (page: Page, where: string) => Promise<void>;
  }
): Promise<void> {
  await openEditor(page);
  await login(page);
  for (const upload of options.uploads) await bringIn(page, upload);

  await runSketch(page, options.code);
  await options.check(page, "エディタ");

  const sketchId = await saveNewSketch(
    page,
    `${options.title} ${randomUUID()}`,
    "public"
  );

  await viewAsGuest(browser, page, sketchId, (guest) =>
    options.check(guest, "作品ページ")
  );
}

/**
 * 書いたスケッチを実行する。
 *
 * 世代の番号では待たない — アセットを持ち込んだ時点で実行が起きることがあり、
 * 何番になるかは経緯で変わる。**描かれた画素**で待つ方が、確かめたいものに近い。
 */
async function runSketch(page: Page, code: string): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
}

/** 別のブラウザコンテキスト (cookie を持たない = 通りすがりの閲覧者)。`author` は保存したエディタ。 */
async function viewAsGuest(
  browser: Browser,
  author: Page,
  sketchId: string,
  read: (page: Page) => Promise<void>
): Promise<void> {
  // 作者以外に見えるのは、エディタの保存に編集の回の区切りが付いた後 (#679)。
  await waitForSeal(author, sketchId);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`/s/${sketchId}`);
    // 正規 URL へ 302 で寄る (ADR 0011)。作者は偽 GitHub がログインさせた人。
    expect(new URL(page.url()).pathname).toBe(
      `/@${FAKE_VIEWER.login}/${sketchId}`
    );
    await read(page);
  } finally {
    await context.close();
  }
}

test.describe("p5 がアセットを読む", () => {
  test("持ち込んだ画像を loadImage が読み、閲覧者の画面でも同じものが描かれる", async ({
    browser,
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, pngUpload());

    await runSketch(page, IMAGE_SKETCH);

    // 左が赤・右が青。読めただけなら向きの取り違えに気付けないので、
    // **左右で違う色の種**を使って中身まで見る。
    await expect
      .poll(() => readPixels(page, IMAGE_POINTS), {
        message: "エディタで画像が描かれていません",
        timeout: 20_000,
      })
      .toEqual([RED, BLUE]);

    const sketchId = await saveNewSketch(
      page,
      `画像 ${randomUUID()}`,
      "public"
    );

    await viewAsGuest(browser, page, sketchId, async (guest) => {
      await expect
        .poll(() => readPixels(guest, IMAGE_POINTS), {
          message: "作品ページで画像が描かれていません",
          timeout: 20_000,
        })
        .toEqual([RED, BLUE]);
    });
  });

  test("持ち込んだ 3D モデルを loadModel が読み、閲覧者の画面でも描かれる", async ({
    browser,
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, objUpload());

    await runSketch(page, MODEL_SKETCH);

    // 中央には立方体の面が出ていて、隅は背景のまま。**隅まで見る**のは、
    // canvas が丸ごと塗り潰されているだけの状態と区別するため
    // (モデルが読めていなくても背景色だけは塗られる)。
    await expect
      .poll(() => readPixels(page, MODEL_POINTS), {
        message: "エディタで 3D モデルが描かれていません",
        timeout: 20_000,
      })
      .toEqual([GREEN, BLACK]);

    const sketchId = await saveNewSketch(
      page,
      `モデル ${randomUUID()}`,
      "public"
    );

    await viewAsGuest(browser, page, sketchId, async (guest) => {
      await expect
        .poll(() => readPixels(guest, MODEL_POINTS), {
          message: "作品ページで 3D モデルが描かれていません",
          timeout: 20_000,
        })
        .toEqual([GREEN, BLACK]);
    });
  });

  test("持ち込んだ STL を loadModel が読み、閲覧者の画面でも描かれる", async ({
    browser,
    page,
  }) => {
    await roundTrip(browser, page, {
      uploads: [stlUpload()],
      code: STL_SKETCH,
      title: "STL",
      check: async (target, where) => {
        await expect
          .poll(() => readPixels(target, MODEL_POINTS), {
            message: `${where}で STL が描かれていません`,
            timeout: 20_000,
          })
          .toEqual([GREEN, BLACK]);
      },
    });
  });

  test("loadModel に GLB を渡すと、止めずにコンソールで読めないと知らせる", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);
    await bringIn(page, glbUpload());

    for (const [mode, code] of [
      ["global", GLTF_GLOBAL_SKETCH],
      ["instance", GLTF_INSTANCE_SKETCH],
    ] as const) {
      await runSketch(page, code);

      await expect(consolePanel(page)).toContainText(`${mode}:done`, {
        timeout: 20_000,
      });
      const notice = consoleLines(page).filter({ hasText: "scene.glb" });
      await expect(notice).toHaveCount(1);
      await expect(notice).toContainText("glTF");
      await expect(notice).toHaveClass(/console-warn/);
      await expect(page.locator("#console .console-error")).toHaveCount(0);
    }
  });

  test("持ち込んだ GIF を loadImage が自前のデコードで読み、閲覧者の画面でも同じものが描かれる", async ({
    browser,
    page,
  }) => {
    await roundTrip(browser, page, {
      uploads: [gifUpload()],
      code: GIF_SKETCH,
      title: "GIF",
      check: async (target, where) => {
        await expect
          .poll(() => readPixels(target, IMAGE_POINTS), {
            message: `${where}で GIF が描かれていません`,
            timeout: 20_000,
          })
          .toEqual([RED, BLUE]);
      },
    });
  });

  test("持ち込んだ JSON・テキスト・CSV をそれぞれのローダーが読み、閲覧者の画面でも同じ値が使われる", async ({
    browser,
    page,
  }) => {
    await roundTrip(browser, page, {
      uploads: dataUploads(),
      code: DATA_SKETCH,
      title: "データ",
      check: async (target, where) => {
        await expect
          .poll(() => readPixels(target, DATA_POINTS), {
            message: `${where}でデータの値が描かれていません (左から JSON・TXT・CSV)`,
            timeout: 20_000,
          })
          .toEqual([RED, GREEN, BLUE]);
      },
    });
  });

  test("持ち込んだフォントを loadFont が読み、閲覧者の画面でもその字形で描かれる", async ({
    browser,
    page,
  }) => {
    await roundTrip(browser, page, {
      uploads: [ttfUpload()],
      code: FONT_SKETCH,
      title: "フォント",
      check: async (target, where) => {
        await expect
          .poll(() => readPixels(target, FONT_POINTS), {
            message: `${where}で検査用フォントの字形が描かれていません`,
            timeout: 20_000,
          })
          .toEqual([RED, RED, BLACK]);
      },
    });
  });

  test("持ち込んだ音声を createAudio が読み、閲覧者の画面でも長さが取れる", async ({
    browser,
    page,
  }) => {
    await roundTrip(browser, page, {
      uploads: [wavUpload()],
      code: AUDIO_SKETCH,
      title: "音声",
      check: async (target, where) => {
        // 音は画素に出ないので、メタデータで見る。長さはヘッダから取られるので、
        // 中身ではなく**配信された WAV そのもの**を読めたことの確かめになる。
        await expect
          .poll(() => readAudioDuration(target), {
            message: `${where}で音声のメタデータが取れていません`,
            timeout: 20_000,
          })
          .toBeCloseTo(TONE_SECONDS, 2);
      },
    });
  });
});
