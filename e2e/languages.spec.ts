/**
 * 英語と日本語の URL (#1310 / ADR 0971)。
 *
 * ほかの試験は日本語の画面だけの形で動かすので (`fixtures/release-context.ts`)、英語を既定にした本番の形は
 * ここで、段階を開いた要求をヘッダーで送って確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import { createWork, paint, relayCastApi, selectWork } from "./cast-stage";
import {
  confirmDialog,
  expectGeneration,
  login,
  loginAsFreshViewer,
  openAccountMenu,
  openAssets,
  openEditor,
  openInspector,
  openSettings,
  replaceEditorContent,
  setProjectName,
  settingsDrawer,
  useFreshViewer,
} from "./helpers";
import { CAST_ORIGIN, WEB_ORIGIN } from "./origins";
import { exhibition } from "./stage-example";
import { formsReady } from "./studio-helpers";

const OFFERED = {
  "X-Test-Environment": "production",
  "X-Test-English": "production",
};
const SKETCH = "/@e2e-author/E2EPublicSketch0";

/** 言語の切り替えを除き、`/ja/` の外を指すサイトの画面へのリンク。 */
function strayLinks(page: Page): Promise<string[]> {
  return page
    .locator('a[href^="/"]:not([hreflang])')
    .evaluateAll((links) =>
      links
        .map((link) => link.getAttribute("href") ?? "")
        .filter((href) => !/^\/(?:ja(?:[/?#]|$)|api\/)/.test(href))
    );
}

/** 作者が書いた文字。どちらの言語でも原文のまま出す。 */
const WRITTEN_BY_AUTHORS = [
  ".card-title",
  ".card-author",
  ".more-title",
  ".lineage-change",
  "a.chip",
  ".headline-title",
  ".activity a.work",
  ".tag-shelf .shelf-head",
  ".studio-title",
  ".studio-card-title",
  ".studio-card-round-title",
  ".room strong",
  ".sketch-title",
  ".sketch-info-title",
  ".sketch-description",
  ".sketch-file",
  ".focus-file",
  ".cast-works button",
  ".fork-source a",
  ".template-line a",
  ".root-title",
  ".studio-submit-title",
  // Cast の出力に添える、ステージで付けた機器の名前
  '[data-part="output-size"]',
  '[data-map="output"]',
].join(",");

/** 英語の画面に残った日本語。言語の切り替えのリンクと、作者が書いた文字を除く。 */
function untranslated(page: Page): Promise<string[]> {
  return page.evaluate((authors) => {
    const skipped = `script, style, [lang="ja"], ${authors}`;
    const work = document.querySelector(".sketch-title")?.textContent.trim();
    const found: string[] = [document.title.replace(work ?? "", "")];
    // 作品ページの説明は作者が書いたもの。
    if (work === undefined)
      for (const meta of document.querySelectorAll("meta[content]"))
        found.push(meta.getAttribute("content") ?? "");
    for (const element of document.body.querySelectorAll("*")) {
      if (element.closest(skipped) !== null) continue;
      for (const name of ["aria-label", "title", "placeholder", "alt"])
        found.push(element.getAttribute(name) ?? "");
      for (const pseudo of ["::before", "::after"])
        found.push(getComputedStyle(element, pseudo).content);
      for (const node of element.childNodes)
        if (node.nodeType === Node.TEXT_NODE)
          found.push(node.textContent?.trim() ?? "");
    }
    return found.filter((text) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(text));
  }, WRITTEN_BY_AUTHORS);
}

test.describe("英語を既定にした環境", () => {
  test.use({ extraHTTPHeaders: OFFERED });

  test("同じ画面を英語と日本語で行き来でき、クエリとフラグメントが残る", async ({
    page,
  }) => {
    await page.goto("/explore?sort=live#here");
    const html = page.locator("html");
    const nav = page.locator("header .site-nav");
    await expect(html).toHaveAttribute("lang", "en");
    await expect(nav.getByRole("link", { name: "Sketches" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await page.getByRole("link", { name: "日本語" }).click();
    await expect(page).toHaveURL("/ja/explore?sort=live#here");
    await expect(html).toHaveAttribute("lang", "ja");
    await expect(nav.getByRole("link", { name: "作品" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await page.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL("/explore?sort=live#here");
  });

  test("作品を見る・探す画面は、英語だけで出る", async ({ page }) => {
    for (const path of [
      "/",
      "/explore",
      "/explore?sort=live",
      "/explore?before=1.AAAAAAAAAAAAAAAA",
      "/search",
      "/search?q=ab",
      "/search?q=neon+ab",
      "/search?q=no-such-sketch",
      "/tags/no-such-tag",
      "/likes",
      "/@e2e-author",
      "/explore/studios",
      "/no-such-page",
    ]) {
      await page.goto(path);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      expect(await untranslated(page), path).toEqual([]);
    }
  });

  test("系譜のページは、作品名のほかは英語だけで出る", async ({ page }) => {
    await page.goto("/@e2e-relay-4/E2ERelayNext0114/lineage");
    const title = await page
      .locator(".lineage-current > .lineage-work .card-title")
      .innerText();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      `Lineage of ${title}`
    );
    const rest = (await untranslated(page)).map((text) =>
      text.replaceAll(title, "")
    );
    expect(
      rest.filter((text) => /[\u3040-\u30ff\u4e00-\u9fff]/.test(text))
    ).toEqual([]);
  });

  test("規約・プライバシーポリシー・支援のページは、同じ版を両方の言語で出す", async ({
    page,
  }) => {
    for (const { path, version, original } of [
      { path: "/terms", version: "#terms-version", original: true },
      { path: "/privacy", version: "#privacy-version", original: true },
      { path: "/sponsor", version: null, original: false },
    ]) {
      await page.goto(path);
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      expect(await untranslated(page), path).toEqual([]);
      const effective = version && (await page.locator(version).textContent());
      const headings = await page.locator("main :is(h2, h3, li)").count();
      if (original) {
        // 英語は参考の翻訳で、正文の日本語へ移れる。
        await page.getByRole("link", { name: "Japanese version" }).click();
        await expect(page).toHaveURL(`/ja${path}`);
        await expect(page.locator("#legal-original")).toContainText("正文です");
      } else {
        await page.goto(`/ja${path}`);
      }
      await expect(page.locator("html")).toHaveAttribute("lang", "ja");
      if (version)
        await expect(page.locator(version)).toHaveText(effective ?? "");
      // 片方だけを直すと、条や項目の数が食い違う。
      await expect(page.locator("main :is(h2, h3, li)")).toHaveCount(headings);
      expect(await strayLinks(page), path).toEqual([]);
    }
  });

  test("作品ページは、操作のダイアログまで英語だけで出る", async ({ page }) => {
    for (const path of [
      SKETCH,
      `${SKETCH}?rev=${"e2e".padEnd(40, "0")}`,
      "/@e2e-author/E2EUnlistedSkt01",
    ]) {
      await page.goto(path);
      await expect(
        page.locator(".account-panel[data-ready='true']")
      ).toBeAttached();
      expect(await untranslated(page), path).toEqual([]);
    }

    await page.goto(SKETCH);
    await login(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.locator("#sketch-fork-button").click();
    await expect(page.locator("#fork-dialog")).toBeVisible();
    expect(await untranslated(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.locator("#sketch-info-toggle").click();
    await page.locator("#sketch-report-button").press("Enter");
    await expect(page.locator("#report-dialog")).toBeVisible();
    expect(await untranslated(page)).toEqual([]);
  });

  test("作品ページの言語はメニューから切り替え、限定公開はどちらでも検索に載せない", async ({
    page,
  }) => {
    await page.goto("/@e2e-author/E2EUnlistedSkt01");
    const robots = page.locator('meta[name="robots"]');
    await expect(robots).toHaveAttribute("content", /noindex/);
    await openAccountMenu(page);
    await page.getByRole("link", { name: "日本語" }).click();
    await expect(page).toHaveURL("/ja/@e2e-author/E2EUnlistedSkt01");
    await expect(page.locator("#sketch-info-toggle")).toContainText("情報");
    await expect(robots).toHaveAttribute("content", /noindex/);
  });

  for (const [name, base, title] of [
    ["英語", "", "Agree to the Terms"],
    ["日本語", "/ja", "利用規約への同意が必要です"],
  ] as const)
    test(`${name}の画面からのログインと同意は、元の${name}の画面へ戻る`, async ({
      page,
    }) => {
      await page.goto(base + SKETCH);
      await loginAsFreshViewer(page, base);
      await expect(page.locator("h1")).toHaveText(title);
      if (base === "") expect(await untranslated(page)).toEqual([]);
      else expect(await strayLinks(page)).toEqual([]);
      await page.locator("#terms-accept").click();
      await expect(page).toHaveURL(base + SKETCH);
      await expect(page.locator("#logout:not([hidden])")).toBeAttached();
    });

  test("ログインに失敗したことも、同じ言語のエディタで知らせる", async ({
    page,
  }) => {
    // 認可へは進まず、戻り先を控えた cookie だけを受け取る。
    await page.request.get("/api/auth/login?next=%2Fja%2Fexplore", {
      maxRedirects: 0,
    });
    await page.goto("/api/auth/callback?error=access_denied");
    await expect(page).toHaveURL((url) => url.pathname === "/ja/edit");
  });

  test("エディタは、設定・資料・知らせまで英語だけで出る", async ({ page }) => {
    await openEditor(page);
    expect(await untranslated(page)).toEqual([]);

    await openSettings(page);
    expect(await untranslated(page)).toEqual([]);
    await settingsDrawer(page).getByRole("button", { name: "Close" }).click();

    for (const tab of ["view", "assets", "reference"] as const) {
      await openInspector(page, tab);
      if (tab === "reference")
        await expect(page.locator("#reference-query")).toBeEnabled();
      expect(await untranslated(page)).toEqual([]);
      if (tab === "view") {
        await page.locator("#shortcuts-open").click();
        await expect(page.locator("#shortcuts")).toBeVisible();
        expect(await untranslated(page)).toEqual([]);
      }
    }

    // ログインしていないまま保存すると、断りと、書きかけが残ることを言う。
    await openInspector(page);
    await page.locator("#save").click();
    await expect(page.locator(".toast, dialog[open]").first()).toBeVisible();
    expect(await untranslated(page)).toEqual([]);
  });

  test("エディタで保存した作品も英語だけで出て、作品ページと行き来できる", async ({
    page,
  }) => {
    await page.goto("/edit");
    await loginAsFreshViewer(page);
    await page.locator("#terms-accept").click();
    await expect(page).toHaveURL((url) => url.pathname === "/edit");
    await expectGeneration(page, 1);
    await setProjectName(page, "Moonlit sea");
    await page.locator("#save").click();
    await expect(page.locator("#save-state")).toHaveAttribute(
      "data-save-status",
      "saved"
    );
    expect(await untranslated(page)).toEqual([]);

    await openAssets(page);
    expect(await untranslated(page)).toEqual([]);
    await expect(page.locator("#sketch-page-exit")).toHaveAttribute(
      "href",
      /^\/s\//
    );

    // 止まっていなければ、同期の再開の画面には選ぶものが無い。
    const id = new URL(page.url()).searchParams.get("sketch");
    await page.goto(`/edit/sync?sketch=${id}`);
    await expect(page.locator("[data-sync-page]")).toBeVisible();
    expect(await untranslated(page)).toEqual([]);
  });

  test("開き直す間の画面は英語だけで出て、同じ言語のエディタへ戻る", async ({
    page,
  }) => {
    await page.goto("/edit/reopen");
    expect(await untranslated(page)).toEqual([]);
    await page.goto("/ja/edit/reopen");
    await expect(page.locator("#reopen-back")).toHaveAttribute(
      "href",
      "/ja/edit"
    );
  });

  test("言語を切り替えても、書きかけのコードを失わない", async ({ page }) => {
    await openEditor(page);
    await replaceEditorContent(page, "// kept across languages");

    await openAccountMenu(page);
    await page.locator("a.language-link").click();
    await expect(page).toHaveURL((url) => url.pathname === "/ja/edit");
    await expectGeneration(page, 1);
    await expect(page.locator(".monaco-editor .view-lines")).toContainText(
      "kept across languages"
    );
    expect(await strayLinks(page)).toEqual([]);
  });

  test("スタジオは、作って招待し、参加し終えるまで英語だけで出る", async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await login(page);
    await page.goto("/studios");
    expect(await untranslated(page)).toEqual([]);

    const create = page.locator("#studio-create-form");
    await create.getByLabel("Title").fill("Night class");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(page.locator("#studio-title")).toHaveText("Night class");
    await formsReady(page);
    expect(await untranslated(page)).toEqual([]);
    const studio = new URL(page.url()).pathname;
    const invite = await page
      .locator("#studio-invite input[data-invite-url]")
      .inputValue();

    await page.goto(`${studio}/settings`);
    await formsReady(page);
    expect(await untranslated(page)).toEqual([]);
    await page
      .locator("#studio-access input[name='visibility'][value='public']")
      .check();
    await expect(confirmDialog(page)).toBeVisible();
    expect(await untranslated(page)).toEqual([]);

    // 日本語の画面で配った URL は、参加し終えるまで日本語のまま。
    for (const [base, join] of [
      ["", "Join"],
      ["/ja", "参加する"],
    ] as const) {
      const context = await browser.newContext({ extraHTTPHeaders: OFFERED });
      const guest = await context.newPage();
      await guest.goto("/edit");
      await loginAsFreshViewer(guest);
      await guest.goto(invite.replace("/studios/", `${base}/studios/`));
      if (base === "") expect(await untranslated(guest)).toEqual([]);
      await guest.getByRole("button", { name: join, exact: true }).click();
      await expect(guest).toHaveURL(`${base}${studio}`);
      if (base === "") expect(await untranslated(guest)).toEqual([]);
      await context.close();
    }
  });

  test("コレクションは、出して感想をもらい、進み具合を見るまで英語だけで出る", async ({
    page,
    browser,
  }) => {
    test.slow();
    await openEditor(page);
    await login(page);
    await page.goto("/studios");
    const create = page.locator("#studio-create-form");
    await create.getByLabel("Title").fill("Night class");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(page.locator("#studio-title")).toHaveText("Night class");
    await formsReady(page);
    const invite = await page
      .locator("#studio-invite input[data-invite-url]")
      .inputValue();

    // 雛形は、日本語の作品ページの URL を貼っても通る。
    await page.locator("#collection-create-open").click();
    const form = page.locator("dialog#collection-create");
    await form.getByLabel("Title").fill("Week 1");
    await form.locator("input[name='template']").fill(`/ja${SKETCH}`);
    await form.locator("input[name='deadline']").fill("2026-01-01T00:00");
    await form.getByRole("button", { name: "Add" }).click();
    await expect(page.locator("#collection-title")).toHaveText("Week 1");
    await formsReady(page);
    expect(await untranslated(page)).toEqual([]);
    const collection = new URL(page.url()).pathname;
    await page.locator("[data-open-entry]").click();
    await expect(page.locator("#studio-entry-dialog")).toBeVisible();
    expect(await untranslated(page)).toEqual([]);

    const context = await browser.newContext({ extraHTTPHeaders: OFFERED });
    const member = await context.newPage();
    await openEditor(member);
    await useFreshViewer(member);
    await login(member);
    await member.goto(invite);
    await member.getByRole("button", { name: "Join", exact: true }).click();
    await expect(member.locator("#studio-title")).toBeVisible();

    // エディタから、保存と一緒に出す。
    await openEditor(member);
    await setProjectName(member, "Slow circles");
    await member.locator("#studio-submit").click();
    const submit = member.locator("#studio-submit-dialog");
    await expect(submit.locator("input[name='collection']")).toBeChecked();
    expect(await untranslated(member)).toEqual([]);
    await submit.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(submit).toBeHidden();
    await expect(member.locator("#studio-submit-open")).toBeVisible();
    expect(await untranslated(member)).toEqual([]);

    await member.goto(collection);
    await formsReady(member);
    await member.locator("[data-feedback-open]").click();
    const feedback = member.locator("#studio-feedback-dialog");
    await feedback.locator("[data-feedback-input]").fill("Lovely motion");
    await feedback.getByRole("button", { name: "Send" }).click();
    await expect(feedback.locator("[data-feedback-item]")).toHaveCount(1);
    expect(await untranslated(member)).toEqual([]);
    await feedback.getByRole("button", { name: "Close" }).click();
    await member.locator("[data-collection] .card").first().click();
    await expect(member.locator("[data-focus-view]")).toBeVisible();
    expect(await untranslated(member)).toEqual([]);
    await context.close();

    await page.reload();
    await formsReady(page);
    await page.locator("[data-award-edit]").click();
    await expect(page.locator("#studio-award-dialog")).toBeVisible();
    expect(await untranslated(page)).toEqual([]);
    await page.keyboard.press("Escape");
    for (const marker of ["progress", "lineage"]) {
      await page.goto(collection);
      await formsReady(page);
      await page.locator("[data-collection-menu-toggle]").click();
      await page.locator(`[data-${marker}-link]`).click();
      await expect(page.locator(`main[data-${marker}]`)).toBeVisible();
      expect(await untranslated(page), marker).toEqual([]);
    }
  });

  test("ステージは、作って保存し、ページで見るまで英語だけで出る", async ({
    page,
  }) => {
    await openEditor(page);
    await useFreshViewer(page);
    await login(page);
    await page.goto("/stages");
    expect(await untranslated(page)).toEqual([]);
    await page.getByRole("link", { name: "Start from scratch" }).click();
    const app = page.locator("[data-stage-editor]");
    await expect(app).toHaveAttribute("data-ready", "true");
    expect(await untranslated(page)).toEqual([]);

    // 置いた物ごとに欄と案内が替わる。どれも一度は選んで見る。
    const inspector = app.locator('[data-part="inspector"]');
    for (const kind of [
      "point",
      "box",
      "prism",
      "ico",
      "wall",
      "projector",
      "room",
    ]) {
      await app.getByRole("button", { name: "Add", exact: true }).click();
      await app.locator(`[data-add="${kind}"]`).click();
      for (const panel of await inspector.locator("details").all())
        if ((await panel.getAttribute("open")) === null)
          await panel.locator("summary").click();
      expect(await untranslated(page), kind).toEqual([]);
    }
    const tree = app.locator('[data-part="tree"]');
    for (const code of ["奥", "A前", "客", "点1"]) {
      await tree.locator(`[data-code="${code}"]`).click();
      expect(await untranslated(page), code).toEqual([]);
    }
    await expect(inspector.locator('[data-k="name"]')).toHaveValue(
      "Reference point"
    );

    await app.getByLabel("Name", { exact: true }).fill("Black box");
    await expect(page).toHaveURL(/\/stages\/[^/]+\/edit$/);
    await expect(app.locator('[data-part="save-state"]')).toHaveAttribute(
      "data-save-state",
      "saved"
    );
    expect(await untranslated(page)).toEqual([]);
    await page.getByRole("link", { name: "Stage page" }).click();
    await expect(page.locator("[data-face-count]")).toHaveText(/surfaces/);
    expect(await untranslated(page)).toEqual([]);

    // 同じステージを日本語で開くと、置いたときの名前も日本語になる。
    await page.goto(`/ja${new URL(page.url()).pathname}/edit`);
    await expect(app).toHaveAttribute("data-ready", "true");
    await expect(tree.locator('[data-code="奥"]')).toContainText("奥の壁");
    await expect(tree.locator('[data-code="A"]')).toContainText("箱");
    expect(await strayLinks(page)).toEqual([]);
  });

  test("Cast には言語ごと移り、出力窓に映るものは言語で変わらない", async ({
    page,
  }) => {
    await page.goto("/edit");
    await login(page);
    const work = await createWork(page, "Red", "public", paint("rgb(255,0,0)"));
    const created = await page.request.post("/api/stages", {
      headers: { Origin: WEB_ORIGIN },
      data: { name: "Hall", visibility: "unlisted", scene: exhibition },
    });
    const { id } = (await created.json()) as { id: string };
    await relayCastApi(page);

    const windows: string[] = [];
    for (const [base, open, select] of [
      ["", "Open in Cast", "Select"],
      ["/ja", "Cast で開く", "選ぶ"],
    ] as const) {
      await page.goto(`${WEB_ORIGIN}${base}/stages/${id}`);
      await page.getByRole("link", { name: open }).click();
      await expect(page).toHaveURL(`${CAST_ORIGIN}${base}/?stage=${id}`);
      await expect(page.locator("#cast-stage")).toContainText("Hall · ");
      await expect(page.locator("#cast-session")).toContainText("e2e-");
      await selectWork(page, work, select);
      const popup = page.waitForEvent("popup");
      await page.locator('[data-control="start"]').click();
      const output = await popup;
      await expect(page.locator('[data-part="state"]')).toHaveText(
        base === "" ? "Projecting" : "映しています"
      );
      windows.push(
        await output.evaluate(
          () =>
            `${document.documentElement.lang} ${document.title} ${document.body.innerText}`
        )
      );
      if (base === "")
        for (const panel of ["works", "mapping", "output", "check"]) {
          const toggle = page.locator(`[data-panel-toggle="${panel}"]`);
          if ((await toggle.getAttribute("aria-expanded")) !== "true")
            await toggle.click();
          await expect(
            page.locator(`.cast-surface [data-panel="${panel}"]`)
          ).toBeVisible();
          expect(await untranslated(page), panel).toEqual([]);
        }
      await page.locator('[data-control="end"]').click();
    }
    expect(windows[1]).toBe(windows[0]);

    // 開いた後に気付いても、同じステージのまま切り替えられる。
    await page.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(`${CAST_ORIGIN}/?stage=${id}`);
    await page.getByRole("link", { name: "日本語" }).click();
    await expect(page).toHaveURL(`${CAST_ORIGIN}/ja/?stage=${id}`);
  });

  test("日本語のページのリンクは、日本語のまま移る", async ({ page }) => {
    await page.goto("/ja/");
    expect(await strayLinks(page)).toEqual([]);

    await page.locator("header .site-nav").getByText("作品").click();
    await expect(page).toHaveURL("/ja/explore");

    // その場で開く検索は、候補も欄の送り先もブラウザで決まる。
    // 移った直後は、まだキーを受け取れないことがある。
    const search = page.locator("#site-search-dialog");
    await expect(async () => {
      if (!(await search.isVisible())) await page.keyboard.press("/");
      await expect(search).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await search.getByRole("combobox").fill("neon");
    await search.getByRole("option").first().waitFor();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/ja/search?q=neon");
  });

  test("ログインした後にブラウザで足すリンクも、日本語のまま移る", async ({
    page,
  }) => {
    await page.goto("/ja/edit");
    const viewer = await loginAsFreshViewer(page, "/ja");
    await page.locator("#terms-accept").click();
    await expect(page).toHaveURL((url) => url.pathname === "/ja/edit");
    await expectGeneration(page, 1);
    await setProjectName(page, "月の海");
    await page.locator("#save").click();
    await expect(page.locator("#save-state")).toHaveAttribute(
      "data-save-status",
      "saved"
    );
    const id = new URL(page.url()).searchParams.get("sketch") ?? "";
    const tagged = await page.request.patch(`/api/sketches/${id}`, {
      headers: { Origin: WEB_ORIGIN },
      data: { tags: ["neon"] },
    });
    expect(tagged.ok()).toBe(true);

    await page.goto(`/ja/edit?sketch=${id}`);
    await expect(page.locator("#tags-input")).toHaveValue("neon");
    await expect(
      page.locator(`a[href="/ja/@${viewer}"]`).first()
    ).toBeAttached();
    expect(await strayLinks(page)).toEqual([]);
  });

  test("転送先も同じ言語になる", async ({ request }) => {
    const get = (path: string) => request.get(path, { maxRedirects: 0 });
    const permalink = await get("/ja/s/E2EPublicSketch0");
    expect(permalink.status()).toBe(302);
    expect(permalink.headers().location).toBe(`/ja${SKETCH}`);
  });

  test("検索エンジンには、言語ごとの正規 URL と対を示す", async ({ page }) => {
    for (const [path, canonical] of [
      [SKETCH, SKETCH],
      [`/ja${SKETCH}`, `/ja${SKETCH}`],
    ] as const) {
      await page.goto(path);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        WEB_ORIGIN + canonical
      );
      for (const [hreflang, href] of [
        ["en", SKETCH],
        ["ja", `/ja${SKETCH}`],
        ["x-default", SKETCH],
      ] as const)
        await expect(
          page.locator(`link[rel="alternate"][hreflang="${hreflang}"]`)
        ).toHaveAttribute("href", WEB_ORIGIN + href);
    }
  });

  test("/ja/ の下に、画面でないものと無いページは出さない", async ({
    request,
  }) => {
    for (const path of [
      "/ja/api/health",
      "/ja/a/x/y.png",
      "/ja/cast/",
      "/ja/robots.txt",
      "/ja/no-such-page",
    ])
      expect((await request.get(path)).status(), path).toBe(404);
  });

  test("無いページの案内も、開いた言語の中で移れる", async ({ page }) => {
    // 照合できないパスと、ページが断ったもの (並びの指定が違う) の両方。
    for (const path of ["/ja/no-such-page", "/ja/explore?sort=unknown"]) {
      expect((await page.goto(path))?.status()).toBe(404);
      await expect(page.locator("html")).toHaveAttribute("lang", "ja");
      expect(await strayLinks(page), path).toEqual([]);
    }
  });
});

test("提供していない環境では、何も付かない URL が日本語で /ja/ は無い", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({
    "X-Test-Environment": "production",
    "X-Test-English": "beta",
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator('link[rel="alternate"]')).toHaveCount(0);
  await expect(page.locator(".language-link")).toHaveCount(0);
  expect((await page.goto("/ja/"))?.status()).toBe(404);
});
