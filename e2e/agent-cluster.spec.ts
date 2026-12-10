/**
 * 実行環境 (preview) のエージェントクラスタの回帰テスト (#527)。
 *
 * 本体 (`p5stage.org`) と実行環境 (`preview.p5stage.org`) は同じサイトの別オリジンなので、
 * ブラウザは既定で同じエージェントクラスタ (= 同じイベントループ) に置きうる。そうなると作品の
 * `while (true) {}` で本体の画面まで固まり、止めることもできない。実行環境は
 * `Origin-Agent-Cluster: ?1` を返してオリジン単位のクラスタを求める (`apps/preview/src/headers.ts`)。
 * E2E の web と preview もポートだけが違う `localhost` で、同じサイトの別オリジン (e2e/origins.ts)。
 *
 * 守ること:
 *
 * - ランナーと作品 (`srcdoc`) は同じオリジンのクラスタに入ったまま (ADR 0007 の、ランナーが
 *   作品の文書に触れる仕組みは崩れない)
 * - 作品が無限ループに入っても本体の画面は応える
 *
 * **このファイルだけ新しい headless (`channel: "chromium"`) で動かす。** 既定の headless shell は
 * サイト単位のプロセス分離をしないので、ヘッダの有無に関わらず本体ごと固まる (試作
 * `scripts/spikes/cast-isolation/measure.ts` と同じ事情)。利用者の Chrome はこちらと同じ。
 *
 * 分かっている限界 (#520 と同じ): 固まった後に「実行」し直しても、ランナーが作品と同じ
 * クラスタで固まっているので届かない。ページを読み込み直せば戻る。WebKit では効かない。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  consolePanel,
  expectGeneration,
  openEditor,
  previewFrame,
  readDraftFile,
  runnerFrame,
  typeIntoEditor,
} from "./helpers";
import { PREVIEW_ORIGIN } from "./origins";

test.use({ channel: "chromium" });

/** 書き換えて実行し、差し替わるまで待つ。 */
async function runSketch(
  page: Page,
  code: string,
  generation: number
): Promise<void> {
  await typeIntoEditor(page, code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expectGeneration(page, generation);
}

/** 期限までに返らなければ `"timeout"`。固まった画面への evaluate は返らない。 */
function within<T>(ms: number, run: () => Promise<T>): Promise<T | "timeout"> {
  return Promise.race([
    run(),
    new Promise<"timeout">((resolve) => {
      setTimeout(() => resolve("timeout"), ms);
    }),
  ]);
}

test.describe("実行環境のエージェントクラスタ (#527)", () => {
  test("実行環境の文書は Origin-Agent-Cluster を返し、ランナーと作品は同じオリジンのクラスタに入る", async ({
    page,
  }) => {
    await openEditor(page);
    const src = await previewFrame(page).getAttribute("src");
    expect(src).not.toBeNull();
    const response = await page.request.get(src as string);
    expect(response.headers()["origin-agent-cluster"]).toBe("?1");

    await runSketch(
      page,
      'window.e2eAgentCluster = true; console.log("e2e-agent-cluster");',
      2
    );
    // 作品の console がランナー経由で本体へ届く (ランナーが作品の文書に触れている)。
    await expect(consolePanel(page)).toContainText("e2e-agent-cluster");

    const runner = runnerFrame(page, PREVIEW_ORIGIN);
    expect(await runner.evaluate(() => window.originAgentCluster)).toBe(true);
    // ランナーは作品の枠を 2 枚持って入れ替える。今の作品が入っている方を見る
    // (退いた方は空にされる途中で、文書が差し替わることがある)。
    // srcdoc はランナーのオリジンを継ぐ (`location.origin` は about:srcdoc なので "null"。
    // 文書のオリジンは `self.origin`)。同じオリジンなので同じクラスタに入る。
    await expect
      .poll(async () => {
        for (const frame of runner.childFrames()) {
          const seen = await frame
            .evaluate(() => ({
              isSketch:
                (window as { e2eAgentCluster?: boolean }).e2eAgentCluster ===
                true,
              origin: self.origin,
              originAgentCluster: window.originAgentCluster,
            }))
            .catch(() => null);
          if (seen?.isSketch) {
            return {
              origin: seen.origin,
              originAgentCluster: seen.originAgentCluster,
            };
          }
        }
        return null;
      })
      .toEqual({ origin: PREVIEW_ORIGIN, originAgentCluster: true });
    // ランナーから作品の文書に触れられる (ADR 0007 の仕組みの前提)。
    expect(
      await runner.evaluate(() =>
        Array.from(document.querySelectorAll("iframe")).every(
          (frame) => frame.contentDocument !== null
        )
      )
    ).toBe(true);
  });

  test("作品が無限ループに入っても本体の画面は固まらず、読み込み直せば次の作品を動かせる", async ({
    page,
  }) => {
    await openEditor(page);
    // 読み込みの途中で固まると `rendered` が返らず世代が進まないので、間を置いてループに入る。
    await runSketch(
      page,
      'console.log("e2e-armed"); setTimeout(() => { while (true) {} }, 1500);',
      2
    );
    await expect(consolePanel(page)).toContainText("e2e-armed");
    // ループに入ったことを、ランナー (作品と同じクラスタ) が応えなくなったことで確かめる。
    // 待たずに本体を見ると、固まる前の本体を見て通ってしまう。
    const runner = runnerFrame(page, PREVIEW_ORIGIN);
    await expect
      .poll(() => within(1000, () => runner.evaluate(() => 1)), {
        timeout: 10_000,
      })
      .toBe("timeout");

    // 本体のイベントループが回っている。ヘッダが無いとここで返らない。
    expect(await within(3000, () => page.evaluate(() => 1))).toBe(1);
    // エディタにも打てて、モデルに入る (下書きに保存される)。
    await typeIntoEditor(page, "// e2e-typed-while-frozen");

    // 固まったランナーには「実行」が届かない (上の限界)。読み込み直すと新しいランナーで動く。
    // 読み込み直すと下書きが開かれて実行されるので、ループの無い中身が保存されてから。
    await expect
      .poll(() => readDraftFile(page))
      .toBe("// e2e-typed-while-frozen");
    await page.reload();
    await expectGeneration(page, 1);
    await runSketch(page, 'console.log("e2e-after-reload");', 2);
    await expect(consolePanel(page)).toContainText("e2e-after-reload");
  });
});
