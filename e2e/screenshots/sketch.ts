/** 画面の証跡: 作品ページ。書き方は `e2e/screenshots.spec.ts` の冒頭。 */

import { expect } from "@playwright/test";

import { FAKE_POINTS_PATH } from "../fake-cloudflare/analytics";
import { FAKE_VIEWER } from "../fake-github/viewer";
import {
  addOlderGistRevisions,
  expectGeneration,
  infoSaved,
  login,
  openEditor,
  openShareMenu,
  openInfoPanel,
  openInspector,
  openSideDrawer,
  openSketchGistId,
  openEditDrawer,
  replaceEditorContent,
  saveAgain,
  saveNewSketch,
  typeIntoEditor,
  waitForSeal,
  wakeSketchCards,
} from "../helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "../origins";
import {
  captureFor,
  SEED_AUTHOR,
  SEED_SKETCH,
  FOREIGN_SKETCH,
  MOTION_VIEWPORT,
  README_SAMPLE,
  settle,
  holdSketchCards,
  type ShotArea,
} from "./capture";
import { test } from "./steady";
import { setTheme } from "../theme";

const SHOTS = [
  {
    file: "sketch-page.png",
    caption:
      "作品ページ (1440 — 作品を全面に描き、上端の帯に題・作者・いいね・派生と表示モード・情報・全画面。左下に版の札、右下に反応 #466)",
  },
  {
    file: "sketch-readme.png",
    caption: "作品ページの「解説」(1280 — 作品の左に開く ADR 1403)",
  },
  {
    file: "sketch-readme-narrow.png",
    caption: "作品ページの「解説」(390 — 作品の下に開く ADR 1403)",
  },
  {
    file: "sketch-info.png",
    caption: "エディタの「作品情報を編集」(説明・タグ・AI の関与 #712)",
  },
  {
    file: "sketch-info-panel.png",
    caption: "エディタの「情報」(説明・作者・データ・履歴・Gist・削除 #712)",
  },
  {
    file: "sketch-views.png",
    caption:
      "作品ページ (作者 — 自分にだけ見える閲覧数がドロワーの「作者にだけ見えます」に出る)",
  },
  {
    file: "share-menu-page.png",
    caption:
      "作品ページの「共有」(作者) — 公開範囲・URL をコピー・派生を作る (ADR 0110 決定 2)",
  },
  {
    file: "share-menu-narrow.png",
    caption:
      "作品ページの「共有」(320・作者) — 帯の幅いっぱいに開く (ADR 0110 決定 2)",
  },
  {
    file: "sketch-page-own-narrow.png",
    caption:
      "作品ページ (320・作者本人 — 帯は 1 段で、題・作者は左下の札。いいねは「♡ 件数」、エディタで開くは「編集」に詰める #670 → #714)",
  },
  {
    file: "view-menu-narrow.png",
    caption:
      "狭い幅の「表示」(390 — コード・分ける・全画面を 1 つのメニューに。オンの項目に「オン」を添え、コードを隠している間の「分ける」は押せない #714 / ADR 0110 決定 5)",
  },
  {
    file: "sketch-page-narrow.png",
    caption:
      "作品ページ (390 — 帯は 1 段: 左にロゴ・いいね・動詞、右に情報・共有・表示・メニュー。題・作者・版のシークバーは左下の札 #714 / ADR 0110 決定 5)",
  },
  {
    file: "sketch-page-overlay.png",
    caption:
      "作品ページ — 重ね (コードを作品に重ね、文字の影で読ませる。コードがスクロール・選択を受ける #321 / ADR 0076)",
  },
  {
    file: "sketch-page-split.png",
    caption: "作品ページ — 分ける (1440 — コードを左・実行面を右 #321)",
  },
  {
    file: "sketch-page-split-narrow.png",
    caption: "作品ページ — 分ける (390 — 実行面の下にコードを積む #321)",
  },
  {
    file: "sketch-page-view-mode-motion.webp",
    caption:
      "作品ページの表示モード (動き) — 帯の「コード」で出す (重ね) → 「分ける」→ 「コード」で隠す → 出す と押す。スケッチは動いたまま (実行 iframe を付け替えない)。出したまま別の作品へ移ると作品だけで始まり、出すと覚えた「分ける」になる #321 / #466 / #1181",
  },
  {
    file: "sketch-page-scrub.png",
    caption:
      "作品ページの版のシークバー — 左下の札。右端が最新で、吹き出しにコピーを保存した時刻と SHA (#399 / #466)",
  },
  {
    file: "sketch-page-scrub-past.png",
    caption:
      "作品ページの版のシークバー — 過去の版へ動かした後。左上に過去の版の札と「最新へ」が出る。ページは遷移していない (#399 / #466)",
  },
  {
    file: "sketch-page-restore.png",
    caption:
      "作品ページで古い版に戻す前の確認 (作者だけ — 左上の札の「この版に戻す」から #1555)",
  },
  {
    file: "sketch-page-restore-narrow.png",
    caption: "作品ページの過去の版の札 (390・作者 — 「この版に戻す」#1555)",
  },
  {
    file: "sketch-page-scrub-older.png",
    caption:
      "作品ページの版のシークバー — 左端まで動かすと、台帳に無い古い版を作者の Gist から左へ並べ足す。つまみは同じ版の上に残り、位置だけ右へずれる (#702 / ADR 0109 決定 6)",
  },
  {
    file: "sketch-page-scrub-gist.png",
    caption:
      "作品ページの版のシークバー — 伸ばした先の最古 (Gist だけにある版)。札は時刻をコミット時刻として「の版」と言い、見出しは「これより古い版はありません」(#702)",
  },
  {
    file: "sketch-page-milestones.png",
    caption:
      "作品ページの版のシークバー — 両端のボタンで前後の節目へ飛ぶ。▼ は提出した版で、吹き出しに出した先 (1280 — #915 / ADR 0915)",
  },
  {
    file: "sketch-page-milestones-narrow.png",
    caption:
      "作品ページの版のシークバーの節目 (390 — 長い題は詰める #915 / ADR 0915)",
  },
  {
    file: "sketch-page-note.png",
    caption:
      "作品ページの版のシークバー — 作者のメモ。見出しの場所に出し、メモのある版には目盛りの下に点を打つ (1280 — #1566 / ADR 1566)",
  },
  {
    file: "sketch-page-note-edit.png",
    caption:
      "作品ページの版のシークバー — 鉛筆を押すと、その場でメモを書ける (作者だけ — #1566)",
  },
  {
    file: "sketch-page-note-narrow.png",
    caption:
      "作品ページの版のシークバーのメモ (390 — 長いメモは 2 行に詰める #1566)",
  },
  {
    file: "sketch-page-cards-motion.webp",
    caption:
      "作品ページの札の出し入れ (動き) — 開いた直後は版と反応の札が出ていて、しばらく触らないと消える。作品の上でポインタを動かすと出る (#505)",
  },
  {
    file: "sketch-page-scrub-motion.webp",
    caption:
      "作品ページの版のシークバー (動き) — つまみを左へ引くとコードと実行が過去の版に入れ替わり、右へ戻すと最新に戻る。ページは遷移しない (#399)",
  },
  {
    file: "sketch-page-info.png",
    caption:
      "作品ページの「情報」(説明・タグ・データと、履歴・関連作品への入口 #712)",
  },
  {
    file: "sketch-page-drawer.png",
    caption: "作品ページ — 「情報」から開く右のドロワー「関連作品」#712",
  },
  {
    file: "sketch-page-more.png",
    caption:
      "作品ページ — 右端のメニュー (トップ・ソースコード・利用規約・プライバシー・稼働状況・明暗・ログイン。JS 無しでも開く — ADR 0099 決定 5)",
  },
  {
    file: "sketch-page-info-narrow.png",
    caption: "作品ページの「情報」(390 — 帯の幅いっぱいに開く #712)",
  },
  {
    file: "sketch-page-drawer-motion.webp",
    caption:
      "作品ページの「情報」と「関連作品」(動き) — 情報を開いて Escape で閉じ、もう一度開いて関連作品のドロワーへ進み「閉じる」で閉じる #712",
  },
  {
    file: "sketch-license-badge.png",
    caption:
      "作品ページの「情報」 — ライセンスは CC BY 4.0 (ライト・本文へのリンク #466 / #630)",
  },
  {
    file: "sketch-license-badge-dark.png",
    caption: "作品ページの「情報」 — ライセンス (ダーク)",
  },
] as const;

const { shotPath, saveMotion } = captureFor<typeof SHOTS>();

function scenes(): void {
  test("作品ページの上端 (320・作者本人) @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){ createCanvas(80,80); background(30); noLoop(); }"
    );
    const id = await saveNewSketch(page, "水面のドローイング", "public");
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await openShareMenu(page);
    await expect(page.locator("#share-visibility-public")).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu-page.png"),
      clip: { x: 1280 - 560, y: 0, width: 560, height: 300 },
    });
    await page.keyboard.press("Escape");
    await expect(page.locator("#share-menu")).toBeHidden();
    await page.setViewportSize({ width: 320, height: 568 });
    await settle(page);
    // 帯 (上端) と左下の名札の両方が入るよう、画面全体を撮る (#714)。
    await page.screenshot({ path: shotPath("sketch-page-own-narrow.png") });
    await openShareMenu(page);
    await settle(page);
    await page.screenshot({
      path: shotPath("share-menu-narrow.png"),
      clip: { x: 0, y: 0, width: 320, height: 360 },
    });
  });

  test("作品ページ @shots", async ({ page }) => {
    // 作品を全面に描き、上端の帯・左下の版の札・右下の反応を載せる (#466 / ADR 0079)。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    // 実行 iframe が着くまで待つ (空の枠を撮っても何も分からない)。
    await expect(page.locator("#stage iframe")).toBeVisible();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page.png") });

    // 帯の「情報」と、そこから開く右のドロワー (関連作品)。
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-info.png") });
    await page.keyboard.press("Escape");
    await openSideDrawer(page, "related");
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-drawer.png") });
    await page.keyboard.press("Escape");

    // 右端のメニュー (サイトの道・テーマ・アカウント — ADR 0099 決定 5)。
    await page.locator("#account-menu-toggle").click();
    await expect(page.locator("#account-menu")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-more.png") });
    await page.keyboard.press("Escape");

    // 表示モード (#321 → ADR 0079 → ADR 0099 決定 4)。コードを出す (重ね) と 分ける。
    await page.locator("#view-code").click();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-overlay.png") });
    await page.locator("#view-split").click();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-split.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-split-narrow.png") });

    // 狭い画面では表示モードが「表示」のメニューになる (#714 / ADR 0110 決定 5)。コードを
    // 隠して既定の形に戻し、帯は 1 段・題は左下の札。
    await page.locator("#view-menu-toggle").click();
    await expect(page.locator("#view-menu")).toBeVisible();
    await page.locator("#view-menu-code").click();
    await expect(page.locator("#view-menu")).toBeHidden();
    await page.locator("#view-menu-toggle").click();
    await expect(page.locator("#view-menu-split")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await settle(page);
    await page.screenshot({ path: shotPath("view-menu-narrow.png") });
    await page.keyboard.press("Escape");
    await expect(page.locator("#view-menu")).toBeHidden();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-narrow.png") });
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-info-narrow.png") });
  });

  test("作品ページの解説 @shots", async ({ page }) => {
    await openEditor(page);
    await login(page);
    await typeIntoEditor(
      page,
      "function setup(){createCanvas(windowWidth,windowHeight);noStroke();for(let y=0;y<height;y+=8)for(let x=0;x<width;x+=8){fill((x*255)/width,(y*255)/height,60);rect(x,y,8)}}"
    );
    await openInspector(page, "readme");
    await page.locator("#readme-start").click();
    await replaceEditorContent(page, README_SAMPLE);
    const id = await saveNewSketch(page, "潮目の観測", "public");
    await waitForSeal(page, id);
    for (const [width, height, file] of [
      [1280, 720, "sketch-readme.png"],
      [390, 844, "sketch-readme-narrow.png"],
    ] as const) {
      await page.setViewportSize({ width, height });
      // 同じ URL の `#` だけが違う移動では読み直されず、作品が前の大きさのまま残る。
      await page.goto("about:blank");
      await page.goto(`/@${FAKE_VIEWER.login}/${id}#readme`);
      await expect(page.locator("#sketch-readme")).toBeVisible();
      await settle(page);
      await page.screenshot({ path: shotPath(file) });
    }
  });

  test("作品ページの版のシークバー @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
    await expect(page.locator("#stage iframe")).toBeVisible();
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub.png") });

    await page.locator(".sketch-scrub-range").focus();
    await page.keyboard.press("Home");
    await expect(page.locator("#sketch-past")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub-past.png") });
  });

  test("作品ページで古い版に戻す @shots", async ({ page }) => {
    const rings = (color: string) =>
      `function setup(){createCanvas(windowWidth,windowHeight);background(12);noFill();stroke("${color}");for(let d=40;d<width;d+=40)circle(width/2,height/2,d)}`;
    await openEditor(page);
    await login(page);
    await replaceEditorContent(page, rings("#7fdbff"));
    const id = await saveNewSketch(page, "水面の輪", "public");
    await replaceEditorContent(page, rings("#ff6b6b"));
    await saveAgain(page);
    await waitForSeal(page, id);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions[data-ready]")).toBeAttached();
    await holdSketchCards(page);
    await page.locator(".sketch-scrub-range").focus();
    await page.keyboard.press("Home");
    await expect(page.locator("#sketch-past-restore")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-restore-narrow.png") });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator("#sketch-past-restore").click();
    await expect(page.locator("dialog.confirm-dialog[open]")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-restore.png") });
  });

  test("作品ページの版のシークバーの節目 @shots", async ({ page }) => {
    const bars = (count: number) =>
      `function setup(){createCanvas(windowWidth,windowHeight);background(12);noStroke();fill("#7fdbff");for(let i=0;i<${count};i++)rect(i*70+20,height/3,50,height/3)}`;
    await openEditor(page);
    await login(page);
    await replaceEditorContent(page, bars(1));
    const id = await saveNewSketch(page, "増える棒", "public");
    await waitForSeal(page, id);
    for (const session of [
      [2, 3, 4, 5],
      [6, 7, 8],
    ]) {
      await page.goto(`/edit?sketch=${id}`);
      for (const count of session) {
        await replaceEditorContent(page, bars(count));
        await saveAgain(page);
      }
      await waitForSeal(page, id);
    }
    // 提出の印は、見られる人にだけ API が返す。ここでは見た目だけを撮るので、答えを置く。
    let title = "第 3 回";
    await page.route(/\/submissions$/, async (route) => {
      const revision = await page
        .locator(".sketch-history-item a[data-revision]")
        .nth(3)
        .getAttribute("data-revision");
      await route.fulfill({ json: { submissions: [{ revision, title }] } });
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator(".sketch-scrub-mark")).toBeVisible();
    await holdSketchCards(page);
    await page.getByRole("button", { name: "前の節目" }).click();
    await expect(page.locator(".sketch-scrub-submission")).toBeVisible();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-milestones.png") });

    title = "第 3 回 繰り返しと変数で模様を作る (情報デザイン演習 B)";
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator(".sketch-scrub-submission")).toBeVisible();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({
      path: shotPath("sketch-page-milestones-narrow.png"),
    });

    // 同じ作品で、作者のメモ (#1566)。長いメモは 2 行に詰まる。
    const { revisions } = (await (
      await page.request.get(`/api/sketches/${id}/revisions`)
    ).json()) as { revisions: { revision: string }[] };
    for (const [at, note] of [
      [0, "棒を 8 本に"],
      [
        3,
        "棒を 1 本ずつ足した。間は 20、幅は 50 にそろえて、画面の幅で数を決める",
      ],
    ] as const)
      await page.request.put(
        `/api/sketches/${id}/revisions/${revisions[at]?.revision}/note`,
        { headers: { Origin: WEB_ORIGIN }, data: { note } }
      );
    await page.unroute(/\/submissions$/);
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator(".sketch-scrub-note")).toHaveCount(2);
    await page.locator(".sketch-scrub-range").focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".sketch-scrub-caption")).toContainText(
      "1 本ずつ"
    );
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-note-narrow.png") });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("button", { name: "メモを直す" }).click();
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-note-edit.png") });
    await page.keyboard.press("Escape");
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-note.png") });
  });

  test("作品ページの版のシークバー (左端の先) @shots", async ({
    page,
    request,
  }) => {
    const code = (marker: string, shade: number) =>
      `function setup(){ createCanvas(400,400); background(${shade}); fill(255); textSize(48); text('${marker}', 40, 200); noLoop(); }`;
    // p5stage で 2 版保存した作品の Gist に、台帳に無いもっと古い版を 2 つ積む。新しい作品では
    // Gist を見に行かない (#914) ので、古くからある種の作品に保存する。
    const id = "E2EOldHistory001";
    await openEditor(page);
    await login(page);
    await page.goto(`/edit?sketch=${id}`);
    await expectGeneration(page, 1);
    await typeIntoEditor(page, code("v3", 90));
    await saveAgain(page);
    await typeIntoEditor(page, code("v4", 120));
    await saveAgain(page);
    await waitForSeal(page, id);
    await addOlderGistRevisions(request, await openSketchGistId(page), [
      code("v1", 30),
      code("v2", 60),
    ]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-scrub")).toBeVisible();
    const range = page.locator(".sketch-scrub-range");
    const before = Number(await range.getAttribute("max"));
    await range.focus();
    await page.keyboard.press("Home");
    await expect(range).toHaveAttribute("max", String(before + 2));
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub-older.png") });

    await range.focus();
    await page.keyboard.press("Home");
    await expect(page.locator(".sketch-past-source")).toHaveText("の版");
    await expect(page.locator(".sketch-scrub-caption")).toHaveText(
      "これより古い版はありません"
    );
    await holdSketchCards(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-page-scrub-gist.png") });
  });

  test("閲覧数 @shots", async ({ page }) => {
    // 作者にだけ出る閲覧数 (#201)。0 では何も伝わらないので、偽の Analytics Engine に
    // 昨日の点を置いて日次の集計を起こしておく (集計するのは終わった日だけ)。
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    const id = await saveNewSketch(page, "tidal-glow-z2w", "public");
    const yesterday = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
    await page.request.put(`${FAKE_GITHUB_ORIGIN}${FAKE_POINTS_PATH}/${id}`, {
      data: {
        points: ["visitor-1", "visitor-2", "visitor-3"].map((visitor) => ({
          visitor,
          timestamp: yesterday,
        })),
      },
    });
    // 保存の直後のページには、まだ中身が出ない (#718)。
    await waitForSeal(page, id);
    await page.request.get("/__scheduled");

    // URL で直接移らず、エディタの出口から移る。出口が編集の回を区切るので、保存した版が
    // 作品の顔になる (ADR 0108)。区切る前に開くと実行面が出ない (#723)。
    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    await expect(page.locator("iframe")).toBeVisible();
    // 閲覧数は作者にだけ、「情報」に出る (ADR 0110 決定 3)。
    await openInfoPanel(page);
    await expect(page.locator("#sketch-views")).toBeVisible();
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-views.png") });
  });

  test("作品の情報 @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "tidal-glow-z2w", "public");
    await openEditDrawer(page);
    await page
      .locator("#description-input")
      .fill("ゆらぐ格子の習作。\nクリックで色が変わります。");
    await page.locator("#tags-input").fill("generative, 格子");
    await page.keyboard.press("Tab");
    await infoSaved(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-info.png") });
    await openInfoPanel(page);
    await settle(page);
    await page.screenshot({ path: shotPath("sketch-info-panel.png") });
  });

  test("作品ページのライセンス @shots", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    // ドロワーの事実の表だけを撮る (ページ全体では小さすぎて読めない — ADR 0079)。
    const facts = page.locator("#sketch-info .sketch-facts");

    await setTheme(page, "light");
    await page.goto(`/@${SEED_AUTHOR}/${FOREIGN_SKETCH}`);
    await openInfoPanel(page);
    await expect(page.locator("#sketch-license")).toBeVisible();
    await settle(page);
    await facts.screenshot({ path: shotPath("sketch-license-badge.png") });

    await setTheme(page, "dark");
    await settle(page);
    await facts.screenshot({
      path: shotPath("sketch-license-badge-dark.png"),
    });
  });

  test("作品ページのドロワー (動き) @shots", async ({ browser }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 帯のボタンで開く → Escape で閉じる → もう一度開いて閉じるボタンで閉じる。
      await page.waitForTimeout(800);
      await openInfoPanel(page);
      await page.waitForTimeout(1200);
      await page.keyboard.press("Escape");
      await expect(page.locator("#sketch-info")).toBeHidden();
      await page.waitForTimeout(1000);
      const drawer = await openSideDrawer(page, "related");
      await page.waitForTimeout(1200);
      await drawer.getByRole("button", { name: "閉じる" }).click();
      await expect(drawer).toBeHidden();
      await page.waitForTimeout(1000);

      await saveMotion(page, testInfo, {
        file: "sketch-page-drawer-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページの表示モード (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await settle(page);
      const from = elapsed();

      // 既定 (コードを隠す) → コードを出す (重ね) → 分ける → コードを隠す → 出す (分ける)。
      await page.waitForTimeout(1000);
      for (const [button, mode] of [
        ["code", "overlay"],
        ["split", "split"],
        ["code", "work"],
        ["code", "split"],
      ] as const) {
        await page.locator(`#view-${button}`).click();
        await expect(page.locator(".sketch-page")).toHaveAttribute(
          "data-view",
          mode
        );
        await page.waitForTimeout(1500);
      }

      // コードを出したまま別の作品へ移っても、作品だけで始まる。出すと覚えた並べ方 (#1181)。
      await page.goto(`/@${SEED_AUTHOR}/E2EAssetSketch01`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await expect(page.locator(".sketch-page")).toHaveAttribute(
        "data-view",
        "work"
      );
      await page.waitForTimeout(2000);
      await page.locator("#view-code").click();
      await expect(page.locator(".sketch-page")).toHaveAttribute(
        "data-view",
        "split"
      );
      await page.waitForTimeout(1500);

      await saveMotion(page, testInfo, {
        file: "sketch-page-view-mode-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページの札の出し入れ (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await expect(page.locator("#sketch-scrub")).toBeVisible();
      const from = elapsed();

      // 開いた直後は出ていて、触らなければ消える。
      const sketchPage = page.locator(".sketch-page");
      await expect(sketchPage).toHaveAttribute("data-cards", "hidden", {
        timeout: 10_000,
      });
      await page.waitForTimeout(1000);

      // 作品の上で動かすと出る (ランナーの知らせ)。止めるとまた消える。
      const stage = await page.locator("#stage").boundingBox();
      if (stage === null) throw new Error("実行面が見えていません");
      const cx = stage.x + stage.width / 2;
      const cy = stage.y + stage.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.move(cx + 120, cy + 40, { steps: 15 });
      await expect(sketchPage).toHaveAttribute("data-cards", "shown");
      await expect(sketchPage).toHaveAttribute("data-cards", "hidden", {
        timeout: 10_000,
      });
      await page.waitForTimeout(1000);

      await saveMotion(page, testInfo, {
        file: "sketch-page-cards-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });

  test("作品ページの版のシークバー (動き) @shots", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      viewport: MOTION_VIEWPORT,
      recordVideo: { dir: testInfo.outputPath("video"), size: MOTION_VIEWPORT },
    });
    try {
      const page = await context.newPage();
      const startedAt = Date.now();
      const elapsed = (): number => (Date.now() - startedAt) / 1000;

      await page.goto(`/@${SEED_AUTHOR}/${SEED_SKETCH}`);
      await expect(page.locator("#stage iframe")).toBeVisible();
      await expect(page.locator("#sketch-scrub")).toBeVisible();
      await settle(page);
      const from = elapsed();

      const range = page.locator(".sketch-scrub-range");
      const box = await range.boundingBox();
      if (box === null) throw new Error("シークバーが見えていません");
      const y = box.y + box.height / 2;

      // 右端 (最新) から左端へ引き、間を置いて右端へ戻す。札は手を動かした時だけ
      // 出て、消えている間は掴めない (#505)。
      await page.waitForTimeout(1000);
      await wakeSketchCards(page);
      await page.mouse.move(box.x + box.width - 4, y);
      await page.mouse.down();
      await page.mouse.move(box.x + 2, y, { steps: 20 });
      await page.mouse.up();
      await expect(page.locator("#sketch-past")).toBeVisible();
      await page.waitForTimeout(1500);
      await page.mouse.move(box.x + 2, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 4, y, { steps: 20 });
      await page.mouse.up();
      await expect(page.locator("#sketch-past")).toBeHidden();
      await page.waitForTimeout(1500);

      await saveMotion(page, testInfo, {
        file: "sketch-page-scrub-motion.webp",
        from,
        clip: { x: 0, y: 0, ...MOTION_VIEWPORT },
      });
    } finally {
      await context.close();
    }
  });
}

export const sketch: ShotArea = { shots: SHOTS, scenes };
