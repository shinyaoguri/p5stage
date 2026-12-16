/**
 * 「実行 iframe が本体と別オリジンにある」ことの回帰テスト (要件 5.1 / ADR 0007)。
 *
 * 移植元の canvastage は逆に「同一オリジンであること」を E2E で守っていた。
 * p5stage では主張が反転するので、ここが**その反転を固定する場所**になる。
 * 単体テストでは確かめられない — オリジン境界も、Worker が実際に返すヘッダも、
 * ブラウザに載せて初めて観測できる。
 */

import { expect, test, type Page } from "@playwright/test";

import {
  PING_INTERVAL_MS,
  STALLED_AFTER_MS,
} from "../apps/web/src/scripts/stall-watch";
import {
  REOPENED_READY_MS,
  REOPEN_PATH,
  REOPEN_WAIT_MS,
} from "../apps/web/src/lib/sketches/reopen-wait";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  confirmDialog,
  consolePanel,
  expectGeneration,
  login,
  openEditor,
  previewFrame,
  replaceEditorContent,
  runButton,
  runnerFrame,
  saveNewSketch,
  startFreshSketch,
  typeIntoEditor,
} from "./helpers";
import { PREVIEW_ORIGIN, WEB_ORIGIN } from "./origins";
import { P5_CDN_URL } from "./p5";
import { sketchRunOrigin } from "./sketch-origins";

test.describe("別オリジン実行", () => {
  test("実行 iframe は本体と別オリジンのランナーを指す", async ({ page }) => {
    await openEditor(page);

    const src = await previewFrame(page).getAttribute("src");
    expect(src).not.toBeNull();

    const frameOrigin = new URL(src as string).origin;
    expect(frameOrigin).toBe(PREVIEW_ORIGIN);
    expect(frameOrigin).not.toBe(new URL(page.url()).origin);
  });

  test("実行 iframe の sandbox と allow は他者コードの前提どおり", async ({
    page,
  }) => {
    await openEditor(page);

    // allow-same-origin は「preview オリジンとして扱う」の意味で、本体オリジンは
    // 与えない。外すと不透明オリジンになり Storage も getUserMedia も使えなくなる。
    await expect(previewFrame(page)).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-same-origin"
    );
    // user activation はクロスオリジンの子フレームへ伝播しないので、
    // 音とカメラは Permissions Policy の委譲で通す。
    const allow = await previewFrame(page).getAttribute("allow");
    for (const feature of ["autoplay", "camera", "microphone"]) {
      expect(allow).toContain(feature);
    }
  });

  test("ランナー文書から本体の DOM には触れられない", async ({ page }) => {
    await openEditor(page);

    // 同一オリジンに戻ってしまうと、他者コードが本体の DOM に届く。
    // 例外になることそのものが、境界が実在する証拠になる。
    const reach = await runnerFrame(page, PREVIEW_ORIGIN).evaluate(() => {
      try {
        return typeof window.parent.document.title === "string"
          ? "reachable"
          : "unknown";
      } catch {
        return "blocked";
      }
    });
    expect(reach).toBe("blocked");
  });

  test("preview は本体以外からの埋め込みを許さない", async ({ request }) => {
    const response = await request.get(`${PREVIEW_ORIGIN}/runner/`);
    expect(response.status()).toBe(200);

    // iframe に載せる前提のオリジンなので X-Frame-Options: DENY は使えない。
    // 埋め込み元は frame-ancestors で本体だけに絞る。
    const headers = response.headers();
    expect(headers["content-security-policy"]).toBe(
      `frame-ancestors ${WEB_ORIGIN}`
    );
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("no-referrer");
  });

  test("本体は宛先の違う postMessage を受け付けない", async ({ page }) => {
    await openEditor(page);

    // postMessage は誰でも送れる共有チャネルで、他人のメッセージも同じ window に届く。
    // 本体は origin・source・封筒 (channel) の 3 つで自分宛てだけを選り分ける。

    // (1) 本体オリジンから、ランナーになりすまして送る。
    await page.evaluate(() => {
      window.postMessage(
        {
          channel: "p5stage",
          message: {
            type: "console",
            level: "error",
            message: "なりすました出力",
            timestamp: 0,
          },
        },
        "*"
      );
    });

    // (2) ランナーから、別のチャネルの封筒で送る。origin も source も正しいので、
    // 選り分けられるのは封筒の宛名だけ (同じ window に他人のメッセージが流れてくる)。
    await runnerFrame(page, PREVIEW_ORIGIN).evaluate((webOrigin: string) => {
      window.parent.postMessage(
        {
          channel: "not-p5stage",
          message: {
            type: "console",
            level: "error",
            message: "別チャネルの出力",
            timestamp: 0,
          },
        },
        webOrigin
      );

      // 正しい経路で送った目印。これが出た時点で、上の 2 通の配送も終わっている
      // (同じ窓へ送ったメッセージは送った順に処理される)。この 1 通が出ること
      // 自体が、経路が生きている証拠にもなる。
      window.parent.postMessage(
        {
          channel: "p5stage",
          message: {
            type: "console",
            level: "log",
            message: "正しい経路の出力",
            timestamp: 0,
          },
        },
        webOrigin
      );
    }, WEB_ORIGIN);

    await expect(consolePanel(page)).toContainText("正しい経路の出力");
    await expect(consolePanel(page)).not.toContainText("なりすました出力");
    await expect(consolePanel(page)).not.toContainText("別チャネルの出力");

    // 割り込みで状態が壊れていないこと (実行は引き続き通る)。
    await page.keyboard.press("ControlOrMeta+Enter");
    await expectGeneration(page, 2);
  });
});

/**
 * 作品の無限ループで本体の画面まで固まらないこと (#527)。
 *
 * 本体と preview は同じサイトなので、そのままでは Chrome が同じプロセス・同じイベントループに
 * 載せる。preview に `Origin-Agent-Cluster: ?1` を付けると、preview だけが別のエージェント
 * クラスタに分かれ、Chrome ではプロセスも分かれる (#520 の試作)。WebKit では効かないが、
 * E2E は chromium だけで回している。
 *
 * `self.originAgentCluster` は見ない。Chrome はヘッダが無くても既定でオリジン単位の
 * クラスタにする (本体の文書でも true になる) が、それだけではプロセスは分かれず、
 * 本体も一緒に固まる。確かめるべきは「固まらない」ことそのもの。
 */
test.describe("作品の無限ループ", () => {
  /** 固まってから知らせが出るまでの、いちばん長い時間 (`stall-watch.ts` の定数の和)。 */
  const STALL_NOTICE_MS = PING_INTERVAL_MS + STALLED_AFTER_MS;
  const STALL_NOTICE_TIMEOUT_MS = STALL_NOTICE_MS + 10_000;

  /** 作品が止まらなくなったことの知らせ (#586)。 */
  const stalledBanner = (page: Page) => page.locator("#stalled-banner");

  /** `promise` が `ms` 以内に決着しなければ "timeout" を返す。 */
  const within = <T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> =>
    Promise.race([
      promise,
      new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), ms)
      ),
    ]);

  test("preview の応答はどれも Origin-Agent-Cluster を付ける", async ({
    request,
  }) => {
    // 同じオリジンの文書で値がばらつくと、最初に読み込んだ文書の値に固定されて食い違う。
    // ランナーの文書だけでなく、スクリプトや見つからない応答にも付いていること。
    for (const path of ["/runner/", "/no-such-file"]) {
      const response = await request.get(`${PREVIEW_ORIGIN}${path}`);
      expect(response.headers()["origin-agent-cluster"], path).toBe("?1");
    }
  });

  test("作品が無限ループに入っても、本体の画面は応え続ける", async ({
    page,
  }) => {
    test.slow();
    await openEditor(page);

    await typeIntoEditor(page, "while (true) {}");
    await page.keyboard.press("ControlOrMeta+Enter");

    // 作品が本当に固まったこと (ランナーは作品と同じイベントループなので応えなくなる)。
    // ここが通らないと、下の「本体が応える」は何も確かめていないことになる。
    await expect
      .poll(
        () =>
          within(
            runnerFrame(page, PREVIEW_ORIGIN).evaluate(() => true),
            1_000
          ),
        { message: "作品が無限ループに入っていません", timeout: 10_000 }
      )
      .toBe("timeout");

    // 本体のイベントループが回っていること。同じプロセスだと evaluate 自体が返らない。
    const longestGap = await within(
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            let last = performance.now();
            let longest = 0;
            const started = last;
            const tick = (now: number): void => {
              longest = Math.max(longest, now - last);
              last = now;
              if (now - started < 1_000) requestAnimationFrame(tick);
              else resolve(longest);
            };
            requestAnimationFrame(tick);
          })
      ),
      5_000
    );
    expect(longestGap, "本体の画面が固まっています").not.toBe("timeout");
    expect(longestGap).toBeLessThan(500);

    // エディタに打った文字が画面に出る (固まったままの作品を書き直せる)。
    await page.keyboard.type(" // e2e-still-alive");
    await expect(page.locator("#editor .view-lines")).toContainText(
      "e2e-still-alive"
    );

    // 止まらなくなったことを知らせる (#586)。読み上げの領域の中に出す。
    const banner = stalledBanner(page);
    await expect(banner).toBeVisible({ timeout: STALL_NOTICE_TIMEOUT_MS });
    await expect(page.getByRole("status").filter({ has: banner })).toHaveText(
      /作品が止まらなくなりました/
    );

    // 次の実行を送っても固まったままなので、知らせは残る。
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.waitForTimeout(1_000);
    await expect(banner).toBeVisible();
  });

  /** 帯の「開き直す」を押し、待つページを経てエディタへ戻るのを待つ。 */
  const reopen = async (page: Page, button: string) => {
    const before = page.url();
    await page.locator(button).click();
    await page.waitForURL((url) => url.pathname === REOPEN_PATH);
    // 待つページに実行 iframe があると、固まったプロセスが片付かない。
    await expect(page.locator("iframe")).toHaveCount(0);
    await page.waitForURL(before, { timeout: REOPEN_WAIT_MS + 10_000 });
  };

  test("動き出した後で止まらなくなった作品を直し、「開き直す」を押すと同じタブで続きから動く (#586)", async ({
    page,
  }) => {
    test.slow();
    await openEditor(page);

    // 画面に出てしばらく動いてから無限ループに入る。知らせは次に実行を押したときに出る。
    await typeIntoEditor(page, "setTimeout(() => { while (true) {} }, 3000);");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expectGeneration(page, 2);
    await page.waitForTimeout(4_000);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(stalledBanner(page)).toBeVisible({
      timeout: STALL_NOTICE_TIMEOUT_MS,
    });

    // 直してすぐ押す。下書きの間引きを待たずに押しても、打った分が残る。
    const historyLength = await page.evaluate(() => history.length);
    await replaceEditorContent(page, 'console.log("e2e-fixed");');
    await reopen(page, "#stalled-reopen");
    await expect(consolePanel(page)).toContainText("e2e-fixed");
    await expect(stalledBanner(page)).toBeHidden();
    // 待つページは履歴に残らない。
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
    await page.waitForTimeout(REOPENED_READY_MS + 1_000);
    await expect(page.locator("#reopen-failed-banner")).toBeHidden();
  });

  test("保存済みの作品も、元の作品へ戻って続きから動く (#586)", async ({
    page,
  }) => {
    test.slow();
    await openEditor(page);
    await login(page);
    await startFreshSketch(page);
    await saveNewSketch(page, "止まらなくなる作品", "unlisted");
    const saved = page.url();
    expect(new URL(saved).searchParams.has("sketch")).toBe(true);

    await replaceEditorContent(page, "while (true) {}");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(stalledBanner(page)).toBeVisible({
      timeout: STALL_NOTICE_TIMEOUT_MS,
    });
    await replaceEditorContent(page, 'console.log("e2e-fixed");');
    await reopen(page, "#stalled-reopen");
    expect(page.url()).toBe(saved);
    await expect(consolePanel(page)).toContainText("e2e-fixed");
  });

  test("p5stage のほかのタブが残っていて動かなければ、閉じるよう案内する (#586)", async ({
    page,
    context,
  }) => {
    // 知らせと案内を 1 度ずつ、待つページを 2 度待つ。
    test.setTimeout(180_000);
    const other = await context.newPage();
    await openEditor(other);
    await page.bringToFront();
    await openEditor(page);
    await typeIntoEditor(page, "while (true) {}");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(stalledBanner(page)).toBeVisible({
      timeout: STALL_NOTICE_TIMEOUT_MS,
    });
    await replaceEditorContent(page, 'console.log("e2e-fixed");');

    await reopen(page, "#stalled-reopen");
    const failed = page.locator("#reopen-failed-banner");
    await expect(failed).toBeVisible({ timeout: REOPENED_READY_MS + 10_000 });
    await expect(failed).toContainText("ほかのタブをすべて閉じて");

    // 案内のとおりに閉じて、もう一度開き直すと動く。
    await other.close();
    await reopen(page, "#reopen-again");
    await expect(consolePanel(page)).toContainText("e2e-fixed");
    await expect(failed).toBeHidden();
  });

  test("下書きを書けず変更が失われるときは、開き直す前に確かめる (#586)", async ({
    page,
  }) => {
    await openEditor(page);
    const before = page.url();
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
      // 帯を出す条件は上のテストが見る。ここでは固めずに押す。
      document.getElementById("stalled-banner")!.hidden = false;
    });
    await replaceEditorContent(page, 'console.log("e2e-unsaved");');
    await page.locator("#stalled-reopen").click();
    await expect(confirmDialog(page)).toContainText("失われます");
    await confirmDialog(page).getByRole("button", { name: "やめる" }).click();
    await expect(confirmDialog(page)).toBeHidden();
    expect(page.url()).toBe(before);
    await expect(page.locator("#stalled-reopen")).toBeEnabled();
  });

  test("待つページは、細工した URL で開いてもエディタへ戻る (#586)", async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto(
      `${REOPEN_PATH}?sketch=https://evil.example/&to=//evil.example`
    );
    await expect(page.locator("#reopen-back")).toHaveAttribute("href", "/edit");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/
    );
    await page.clock.fastForward(REOPEN_WAIT_MS);
    await page.waitForURL(
      (url) => url.origin === WEB_ORIGIN && url.pathname === "/edit"
    );
  });

  test("p5.js の読み込みが遅いだけの作品では、止まらなくなったと知らせない (#586)", async ({
    page,
  }) => {
    test.slow();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested = false;
    await page.route(P5_CDN_URL, async (route) => {
      requested = true;
      await held;
      await route.continue();
    });

    await page.goto("/edit");
    await expect.poll(() => requested).toBe(true);
    // 無限ループなら知らせが出ている長さ (上の 2 件) を待つ。
    await page.waitForTimeout(STALL_NOTICE_MS + 1_000);
    await expect(runButton(page)).not.toHaveAttribute("data-generation", "1");
    await expect(stalledBanner(page)).toBeHidden();

    release();
    await expectGeneration(page, 1);
    // 動いているふつうの作品に、実行と停止を送っても出ない。
    await page.keyboard.press("ControlOrMeta+Enter");
    await expectGeneration(page, 2);
    await runButton(page).click();
    await page.waitForTimeout(STALL_NOTICE_MS + 1_000);
    await expect(stalledBanner(page)).toBeHidden();
  });
});

/** 中身のあるスケッチの文書の題。差し替えの途中で外れたフレームは飛ばす。 */
async function sketchTitles(page: Page) {
  const titles: string[] = [];
  for (const frame of page.frames()) {
    if (frame.url() !== "about:srcdoc") continue;
    try {
      titles.push(await frame.evaluate(() => document.title));
    } catch {
      // 次の呼び出しで見直す。
    }
  }
  return titles;
}

test.describe("作品ごとの実行オリジン (#628)", () => {
  test("作品ページは作品ごとのオリジンで動き、別の作品の保存したデータを読めない", async ({
    page,
  }) => {
    await openEditor(page);
    await login(page);

    // 1 つめの作品は、前に置いた値を題に出してから、閲覧者の端末に値を置く。
    await typeIntoEditor(
      page,
      'document.title = "a:" + localStorage.getItem("p5stage-e2e-probe"); localStorage.setItem("p5stage-e2e-probe", "planted");'
    );
    const first = await saveNewSketch(page, "値を置く作品", "public");

    // 2 つめの作品は同じ鍵を読む。
    await startFreshSketch(page);
    await replaceEditorContent(
      page,
      'document.title = "b:" + localStorage.getItem("p5stage-e2e-probe");'
    );
    const second = await saveNewSketch(page, "値を読む作品", "public");

    await page.goto(`/@${FAKE_VIEWER.login}/${first}`);
    await expect(previewFrame(page)).toHaveAttribute(
      "src",
      `${await sketchRunOrigin(first)}/runner/`
    );
    await expect
      .poll(() => sketchTitles(page), { timeout: 15_000 })
      .toContain("a:null");

    // 同じ閲覧者・同じ埋め込み元でも、別の作品からは見えない。
    await page.goto(`/@${FAKE_VIEWER.login}/${second}`);
    await expect(previewFrame(page)).toHaveAttribute(
      "src",
      `${await sketchRunOrigin(second)}/runner/`
    );
    await expect
      .poll(() => sketchTitles(page), { timeout: 15_000 })
      .toContain("b:null");

    // 同じ作品をもう一度開けば、置いた値は残っている (作品ごとに固定のオリジン)。
    await page.goto(`/@${FAKE_VIEWER.login}/${first}`);
    await expect
      .poll(() => sketchTitles(page), { timeout: 15_000 })
      .toContain("a:planted");
  });
});
