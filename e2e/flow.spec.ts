/**
 * ログインから閲覧までの通し (Phase 2-7)。
 *
 * Phase 2 の完了条件そのもの — **ログイン → 作成 → 保存 (Gist リビジョン) →
 * 別ブラウザの作品ページで閲覧**。他の spec が「ログインが要る操作は踏めない」と
 * 書いて避けてきた道を、ここだけが通しで踏む。
 *
 * GitHub へのリクエストは偽 GitHub が受ける (`fake-github/server.ts` / ADR 0013)。
 * 差し替わっているのは**宛先だけ**で、認可コードのやり取りも `state` の検証も
 * `__Host-` cookie の発行も本物と同じ経路を通る。
 *
 * 閲覧側を `browser.newContext()` で開くのは、**cookie を持たない人**として見るため。
 * 同じコンテキストで開くと、自分のセッションで見えているだけかもしれない。
 */

import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { FAKE_VIEWER } from "./fake-github/viewer";
import {
  accountMenuToggle,
  addFile,
  answerConfirm,
  closeSketchInfo,
  completeLogin,
  fileTab,
  gistLink,
  hasSketchCanvas,
  login,
  logout,
  openAccountMenu,
  openAdopt,
  openEditor,
  openShareMenu,
  openSketchDrawer,
  openSketchInfo,
  openWorkMenu,
  projectName,
  readStoredDraft,
  saveAgain,
  saveButton,
  saveNewSketch,
  saveStatus,
  setProjectName,
  switchVisibility,
  toasts,
  typeIntoEditor,
  waitForSeal,
} from "./helpers";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** 作品ページのコード表示から探す目印。 */
const MARKER = "E2E_FLOW_MARKER";

/** 1 行で書ける形にする (Monaco の自動補完と喧嘩しないため — helpers.ts)。 */
function sketchCode(marker: string): string {
  return `function setup(){ createCanvas(120,120); background(20); noLoop(); } // ${marker}`;
}

/** ログインして、スケッチを書ける状態にする。 */
async function signedInEditor(page: Page): Promise<void> {
  await openEditor(page);
  await login(page);
}

/** 保存パネルに出ている Gist リンクから、正本の Gist ID を取る。 */
async function savedGistId(page: Page): Promise<string> {
  const href = await gistLink(page).getAttribute("href");
  const id = (href ?? "").split("/").pop() ?? "";
  expect(id).not.toBe("");
  return id;
}

/**
 * **正本 (Gist) に何が書かれたか**を直接見る。
 *
 * 作品ページに出るのは R2 のコピーで、これは保存要求の中身をそのまま書いたもの
 * (ADR 0011)。つまり作品ページだけを見ていると「Gist には書けていないのに
 * 正しく見える」状態を見逃す。正本の確認はここでしかできない。
 */
async function readGistFiles(
  request: APIRequestContext,
  gistId: string
): Promise<Record<string, string>> {
  // 偽 GitHub は資格の無い要求を 401 で返す。中身は問わないので app 側の形で足りる。
  const response = await request.get(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
    headers: { Authorization: "Basic e2e" },
  });
  expect(response.status()).toBe(200);

  const body = (await response.json()) as {
    files: Record<string, { content: string }>;
  };
  return Object.fromEntries(
    Object.entries(body.files).map(([name, file]) => [name, file.content])
  );
}

/**
 * 正本 (Gist) が公開として作られたか。
 *
 * 保存で作る Gist は**常に secret** (#165)。作品が公開でも Gist は公開にしない —
 * そうしておかないと、後から限定公開に変えたときに GitHub 上だけ公開のまま残る
 * (ADR 0010 が避けた「限定公開のつもりが Gist は公開のまま」)。正本を読まないと
 * 分からないので、ここで直接見る。
 */
async function readGistIsPublic(
  request: APIRequestContext,
  gistId: string
): Promise<boolean> {
  const response = await request.get(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
    headers: { Authorization: "Basic e2e" },
  });
  expect(response.status()).toBe(200);

  const body = (await response.json()) as { public: boolean };
  return body.public;
}

/** p5stage の外で作られた自分の Gist を、偽 GitHub に直接置く。ID を返す。 */
async function createGistOnGitHub(
  request: APIRequestContext,
  files: Record<string, string>
): Promise<string> {
  const response = await request.post(`${FAKE_GITHUB_ORIGIN}/gists`, {
    headers: { Authorization: "Basic e2e" },
    data: {
      description: "外で作った Gist",
      public: true,
      files: Object.fromEntries(
        Object.entries(files).map(([name, content]) => [name, { content }])
      ),
    },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { id: string };
  return body.id;
}

/** 作者が GitHub 側で Gist を消した状況を作る (ADR 0026)。 */
async function deleteGistOnGitHub(
  request: APIRequestContext,
  gistId: string
): Promise<void> {
  const response = await request.delete(
    `${FAKE_GITHUB_ORIGIN}/gists/${gistId}`,
    { headers: { Authorization: "Basic e2e" } }
  );
  expect(response.status()).toBe(204);
}

/** 器 (D1 の作品) 側の公開範囲。 */
async function readVisibility(page: Page, sketchId: string): Promise<string> {
  const response = await page.request.get(`/api/sketches/${sketchId}`);
  expect(response.ok()).toBe(true);

  const body = (await response.json()) as {
    sketch?: { visibility?: string };
  };
  return body.sketch?.visibility ?? "";
}

test.describe("ログインの一連の流れ", () => {
  test("認可から戻るとログイン済みになり、セッションは __Host- cookie に載る", async ({
    page,
    context,
  }) => {
    await signedInEditor(page);

    // 誰としてログインしているかは、操作列ではアバター 1 つにまとめてある (#41 の 2)。
    // 文字では出ないので、ボタンの名前 (ホバーと支援技術が読むもの) で確かめる。
    await expect(accountMenuToggle(page)).toHaveAttribute(
      "aria-label",
      new RegExp(FAKE_VIEWER.login)
    );

    const session = (await context.cookies()).find(
      (cookie) => cookie.name === "__Host-p5stage_session"
    );
    // 属性が 1 つでも欠けるとブラウザが `__Host-` として扱わず、
    // 実行オリジン (same-site) から上書きできてしまう (ADR 0008)。
    expect(session).toMatchObject({
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    });
    expect(session?.domain).toBe("localhost");
  });

  test("ログアウトすると未ログインに戻る", async ({ page }) => {
    await signedInEditor(page);

    await logout(page);

    // 開閉ボタンは残り、アイコンがアバターから人の形へ戻る。中身はログインの導線へ
    // 入れ替わる。
    await expect(
      accountMenuToggle(page).locator("img.account-avatar")
    ).toHaveCount(0);
    await openAccountMenu(page);
    await expect(page.locator("#login")).toBeVisible();
    await expect(page.locator("#logout")).toBeHidden();
  });

  test("作品ページでログインすると、エディタではなく同じページへ戻る", async ({
    page,
  }) => {
    // シードの公開作品。持ち主ではない人として開き、帯の右端のメニュー (エディタと同じ
    // 部品 — ADR 0099 決定 5) からログインする。
    const sketchPath = "/@e2e-author/E2EPublicSketch0";
    await page.goto(sketchPath);
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    await openAccountMenu(page);
    await page.locator("#login").click();
    // 利用規約に未同意なら同意の画面を挟む (#290)。戻り先はその先でも変わらない。
    await completeLogin(page, () =>
      page.locator("#login-consent .account-consent-proceed").click()
    );

    // 戻り先は認可のリダイレクトを挟んでも、ログインを始めたページのまま (既定の /edit ではない)。
    await expect(page).toHaveURL(new RegExp(`${sketchPath}$`));
    await expect(
      accountMenuToggle(page).locator("img.account-avatar")
    ).toBeVisible();
  });
});

test.describe("保存から閲覧まで", () => {
  test("保存の状態は保存アイコン自身が持つ", async ({ page }) => {
    await signedInEditor(page);

    // まだ一度も保存していない = Gist にも載っていない (灰)。
    await expect(saveButton(page)).toHaveAttribute(
      "data-save-status",
      "unsaved"
    );
    await expect(saveButton(page)).toHaveAttribute("data-gist", "none");

    await saveNewSketch(page, "状態の見え方", "unlisted");
    // 保存できた = 緑 (#41 の 6)。載った先は自分の Gist (#87 の段階 4)。
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(saveButton(page)).toHaveAttribute("data-gist", "present");

    await typeIntoEditor(page, sketchCode("E2E_DIRTY"));

    // 書き換えたら未保存の変更 = 橙のドット。文字で出していた頃と違い、書いて
    // いる間ずっと同じ場所に出続けるものではない。
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "dirty");
    // **色とドットは別の軸**。手元に送っていない変更があっても、前の版は
    // Gist に載ったまま (緑 + 橙のドット)。
    await expect(saveButton(page)).toHaveAttribute("data-gist", "present");
    // **色もドットも読み上げられない**ので、文字は支援技術向けに残してある。
    await expect(saveStatus(page)).toHaveText("未保存の変更があります");
    // ただし**名前は「保存」のまま**動かさない。名前は押すと何が起きるかで、
    // 今どうなっているかは説明として別に渡す (ホバーで状態まで読まされない)。
    await expect(saveButton(page)).toHaveAttribute("aria-label", "保存");
    // 説明は保存の状態と、下書きの退避 (ADR 0099 決定 6) の 2 つ。
    await expect(saveButton(page)).toHaveAttribute(
      "aria-describedby",
      "save-status save-draft"
    );
  });

  /**
   * 保存は尋ねない (#87 の段階 5)。
   *
   * エディタは投影されながら書かれる場所でもあるので、押した先に画面いっぱいの
   * ダイアログを出さない。決めるべき値 (名前・公開範囲) は押す前から揃っている。
   */
  test("保存はダイアログを出さず、設定の公開範囲 (既定は限定公開) で作る", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);
    await setProjectName(page, "e2e-尋ねない保存");

    await page.locator("#save").click();

    // 尋ねるダイアログはどれも開かない (以前はここで公開範囲を選ばせていた)。
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

    // 尋ねない代わりに、**何として作られたか**は言う。ギャラリーに載るかどうかは
    // 知らずに済ませてよいことではないので、変え方と一緒に言う (#165)。
    await expect(toasts(page, "success")).toContainText(
      "限定公開で保存しました"
    );

    const id = new URL(page.url()).searchParams.get("sketch") ?? "";
    expect(id).not.toBe("");
    // 何も選ばなければギャラリーには載らない。載せるのは本人が公開を選んだときだけ。
    expect(await readVisibility(page, id)).toBe("unlisted");
    // 器だけ限定公開で正本が公開、が起きていないことを正本側で確かめる。
    expect(await readGistIsPublic(request, await savedGistId(page))).toBe(
      false
    );
  });

  test("設定を公開にすると作品は公開で作られ、Gist は secret のまま", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);

    // `saveNewSketch` は設定で公開範囲を決めてから保存する (helpers.ts)。
    const id = await saveNewSketch(page, "e2e-公開で保存", "public");

    await expect(toasts(page, "success")).toContainText("公開で保存しました");
    expect(await readVisibility(page, id)).toBe("public");
    // 作品は公開でも、正本の Gist は secret (#165)。
    expect(await readGistIsPublic(request, await savedGistId(page))).toBe(
      false
    );
  });

  test("保存した作品の公開範囲を「共有」から変えられ、Gist は secret のまま", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);
    const id = await saveNewSketch(page, "e2e-公開範囲を変える", "public");
    const gistId = await savedGistId(page);

    const message = await switchVisibility(page, "unlisted");
    expect(message).toContain("限定公開にします");
    // secret の Gist なので、GitHub 上は公開のまま、の断りは出ない。
    expect(message).not.toContain("GitHub 上の Gist は公開のまま");

    // 直前の保存・取り込みのトーストがまだ残っているので、文言で絞る。
    await expect(
      toasts(page, "success").filter({ hasText: "限定公開にしました" })
    ).toBeVisible();
    expect(await readVisibility(page, id)).toBe("unlisted");
    expect(await readGistIsPublic(request, gistId)).toBe(false);

    // 選ばれている側も変わり、ドロワーの行も同じことを言う。
    await openShareMenu(page);
    await expect(page.locator("#share-visibility-unlisted")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.keyboard.press("Escape");
    await openSketchInfo(page);
    await expect(page.locator("#sketch-visibility")).toHaveText("限定公開");
  });

  test("公開の Gist を取り込んだ作品を限定公開にするときは、GitHub 上は公開のままだと言う", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);
    const gistId = await createGistOnGitHub(request, {
      "index.html": '<!doctype html><script src="sketch.js"></script>',
      "sketch.js": sketchCode("PUBLIC_GIST_MARKER"),
    });
    await openAdopt(page);
    await page
      .locator("#adopt-ref")
      .fill(`https://gist.github.com/${FAKE_VIEWER.login}/${gistId}`);
    await page.locator("#adopt-confirm").click();
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");

    expect(await switchVisibility(page, "unlisted")).toContain(
      "GitHub 上の Gist は公開のまま"
    );

    // 直前の保存・取り込みのトーストがまだ残っているので、文言で絞る。
    await expect(
      toasts(page, "success").filter({ hasText: "限定公開にしました" })
    ).toBeVisible();
    const id = new URL(page.url()).searchParams.get("sketch") ?? "";
    expect(await readVisibility(page, id)).toBe("unlisted");
  });

  test("保存した作品を、未ログインの別ブラウザが開いて実行できる", async ({
    page,
    browser,
    request,
  }) => {
    await signedInEditor(page);
    await typeIntoEditor(page, sketchCode(MARKER));

    const id = await saveNewSketch(page, "通しの作品", "public");

    // 正本が自分の GitHub にあることが画面から辿れる (要件 3.1)。
    await expect(gistLink(page)).toHaveAttribute("href", /gist\.github\.com\//);
    // その Gist に中身が入っている (正本は Gist — ADR 0002)。
    // ファイル名で引くときは**キーの一覧**を見る。`toHaveProperty` はドットを
    // パスの区切りとして読むので、拡張子付きの名前とは噛み合わない。
    const gistFiles = await readGistFiles(request, await savedGistId(page));
    expect(gistFiles["sketch.js"]).toContain(MARKER);
    expect(Object.keys(gistFiles)).toContain("index.html");

    // ここから先は cookie を持たない人として見る。エディタの保存は編集の回の区切りまで
    // 作者以外に見えない (#679)。
    await waitForSeal(page, id);
    const viewer = await browser.newContext({ baseURL: WEB_ORIGIN });
    const viewerPage = await viewer.newPage();
    try {
      // 恒久リンクから入っても正規 URL に着く (ADR 0011)。
      await viewerPage.goto(`/s/${id}`);
      expect(new URL(viewerPage.url()).pathname).toBe(
        `/@${FAKE_VIEWER.login}/${id}`
      );

      await expect(viewerPage.locator("h1")).toHaveText("通しの作品");
      await expect(viewerPage.locator(".sketch-author")).toContainText(
        FAKE_VIEWER.login
      );
      // 中身は R2 のコピーから出る (閲覧経路は GitHub を叩かない — ADR 0011)。
      await expect(
        viewerPage.locator('.sketch-file[data-file="sketch.js"]')
      ).toContainText(MARKER);

      await expect
        .poll(() => hasSketchCanvas(viewerPage), { timeout: 15_000 })
        .toBe(true);
    } finally {
      await viewer.close();
    }
  });

  test("保存し直すと、正本も閲覧者に見える中身も新しくなる", async ({
    page,
    browser,
    request,
  }) => {
    await signedInEditor(page);
    await typeIntoEditor(page, sketchCode("BEFORE_MARKER"));
    const id = await saveNewSketch(page, "書き直す作品", "public");
    const gistId = await savedGistId(page);

    // 2 回目は既存の Gist への PATCH になり、新しいリビジョンが配信に載る。
    await typeIntoEditor(page, sketchCode("AFTER_MARKER"));
    await saveAgain(page);

    // 正本が書き変わっていること (作品ページだけ見ていると、Gist へ届いて
    // いなくてもコピーのおかげで正しく見えてしまう)。
    expect((await readGistFiles(request, gistId))["sketch.js"]).toContain(
      "AFTER_MARKER"
    );

    // 閲覧者に見えるのは編集の回の区切りの後 (#679)。
    await waitForSeal(page, id);
    const viewer = await browser.newContext({ baseURL: WEB_ORIGIN });
    const viewerPage = await viewer.newPage();
    try {
      await viewerPage.goto(`/@${FAKE_VIEWER.login}/${id}`);

      const code = viewerPage.locator('.sketch-file[data-file="sketch.js"]');
      await expect(code).toContainText("AFTER_MARKER");
      await expect(code).not.toContainText("BEFORE_MARKER");
    } finally {
      await viewer.close();
    }
  });

  test("エディタで消したファイルは Gist からも消える", async ({
    page,
    browser,
    request,
  }) => {
    // PATCH は**送らなかったファイルを残す**ので、消えた名前に null を送る必要がある
    // (gist-payload.ts)。ここが抜けると Gist にファイルが残り、次に開いたとき甦る。
    await signedInEditor(page);
    await addFile(page, "memo.txt");
    await typeIntoEditor(page, "消えるはずのファイル");

    const id = await saveNewSketch(page, "ファイルを消す作品", "public");
    const gistId = await savedGistId(page);
    expect(Object.keys(await readGistFiles(request, gistId))).toContain(
      "memo.txt"
    );

    await fileTab(page, "memo.txt").locator(".file-tab-remove").click();
    await answerConfirm(page, "削除する");
    await saveAgain(page);

    // 正本から消えていること。コピー (R2) は保存要求の中身をそのまま書くので、
    // 作品ページだけ見ていると Gist に残ったままでも消えたように見える。
    const names = Object.keys(await readGistFiles(request, gistId));
    expect(names).not.toContain("memo.txt");
    expect(names).toContain("sketch.js");

    // 閲覧者に見えるのは編集の回の区切りの後 (#679)。
    await waitForSeal(page, id);
    const viewer = await browser.newContext({ baseURL: WEB_ORIGIN });
    const viewerPage = await viewer.newPage();
    try {
      // 既定の「作品」はコードを出さないので、重ねて開く (#466)。
      await viewerPage.goto(`/@${FAKE_VIEWER.login}/${id}?view=overlay`);

      await expect(
        viewerPage.locator('.sketch-tab[data-file="sketch.js"]')
      ).toBeVisible();
      await expect(
        viewerPage.locator('.sketch-tab[data-file="memo.txt"]')
      ).toHaveCount(0);
    } finally {
      await viewer.close();
    }
  });
});

test.describe("正本の取り込み (Phase 2-6)", () => {
  test("自分の Gist を取り込むと、その Gist を正本にした作品ができる", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);

    // p5stage の外で作られた自分の Gist (偽 GitHub に直接置く)。
    const gistId = await createGistOnGitHub(request, {
      "index.html": '<!doctype html><script src="sketch.js"></script>',
      "sketch.js": sketchCode("ADOPTED_MARKER"),
    });
    const gistUrl = `https://gist.github.com/${FAKE_VIEWER.login}/${gistId}`;

    await openAdopt(page);
    await page.locator("#adopt-ref").fill(gistUrl);
    await page.locator("#adopt-confirm").click();

    // 取り込みは「開き直した」のと同じ扱いなので、時刻の付かない「保存済み」になる。
    // 時刻が付くかどうかはアイコンの色に出ないので、支援技術へ渡している文字の方で
    // 見る (#41 の 6)。
    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(saveStatus(page)).toHaveText("保存済み");
    expect(new URL(page.url()).searchParams.get("sketch")).not.toBeNull();

    expect(await savedGistId(page)).toBe(gistId);
    // 取り込んだ中身がそのままエディタに載る (もう一度 GitHub を読みに行かない)。
    await expect(page.locator("#editor")).toContainText("ADOPTED_MARKER");
  });
});

test.describe("Gist が GitHub 側で消えた作品 (ADR 0026)", () => {
  /** 保存して、その Gist を GitHub 側で消した作品を用意する。 */
  async function frozenSketch(
    page: Page,
    request: APIRequestContext,
    title: string
  ): Promise<{ id: string; gistId: string }> {
    await signedInEditor(page);
    await typeIntoEditor(page, sketchCode(MARKER));
    const id = await saveNewSketch(page, title, "public");
    // 履歴を 2 版にする (凍結しても過去の版が開けることを見るため)。
    await typeIntoEditor(page, sketchCode("SECOND_MARKER"));
    await saveAgain(page);
    const gistId = await savedGistId(page);

    await deleteGistOnGitHub(request, gistId);
    return { id, gistId };
  }

  test("保存しようとすると凍結し、編集できなくなる (読み込み直しても凍結のまま)", async ({
    page,
    request,
  }) => {
    const { id } = await frozenSketch(page, request, "凍る作品");

    await typeIntoEditor(page, sketchCode("UNSAVED_MARKER"));
    await page.locator("#save").click();

    await expect(page.locator("#frozen-banner")).toBeVisible();
    await expect(saveButton(page)).toHaveAttribute(
      "data-save-status",
      "frozen"
    );
    await expect(saveButton(page)).toBeDisabled();

    // 打っても中身は変わらない (Monaco の読み取り専用)。
    await page.locator("#editor .view-lines").click();
    await page.keyboard.type("TYPED_WHILE_FROZEN");
    await expect(page.locator("#editor")).not.toContainText(
      "TYPED_WHILE_FROZEN"
    );

    // 凍結は取り消せない印として D1 に残る。開き直しても凍結のまま、未保存の
    // 変更は下書きから戻る。下書きは間引いて書かれるので、書けたのを待ってから開き直す。
    await expect
      .poll(async () => JSON.stringify(await readStoredDraft(page)))
      .toContain("UNSAVED_MARKER");
    await page.goto(`/edit?sketch=${id}`);
    await expect(page.locator("#frozen-banner")).toBeVisible();
    await expect(page.locator("#editor")).toContainText("UNSAVED_MARKER");
  });

  test("「この中身で新しいスケッチを作る」で、未保存の変更ごと別の作品になる", async ({
    page,
    request,
  }) => {
    const { id, gistId } = await frozenSketch(page, request, "持ち出す作品");

    await typeIntoEditor(page, sketchCode("CARRIED_MARKER"));
    await page.locator("#save").click();
    await expect(page.locator("#frozen-banner")).toBeVisible();

    await page.locator("#frozen-continue").click();

    await expect(saveButton(page)).toHaveAttribute("data-save-status", "saved");
    await expect(page.locator("#frozen-banner")).toBeHidden();
    const continued = new URL(page.url()).searchParams.get("sketch");
    expect(continued).not.toBeNull();
    expect(continued).not.toBe(id);
    await expect(projectName(page)).toHaveValue("持ち出す作品 (続き)");

    // 新しい Gist に、未保存だった変更が載っている。
    const newGistId = await savedGistId(page);
    expect(newGistId).not.toBe(gistId);
    const files = await readGistFiles(request, newGistId);
    expect(files["sketch.js"]).toContain("CARRIED_MARKER");

    // 続きの作品には系譜を付けない。元の作品は凍結のまま。
    const opened = await page.request.get(`/api/sketches/${continued}`);
    const body = (await opened.json()) as {
      sketch?: { forkedFromSketchId?: string | null };
    };
    expect(body.sketch?.forkedFromSketchId).toBeNull();
    const original = await page.request.get(`/api/sketches/${id}`);
    const originalBody = (await original.json()) as {
      sketch?: { gistDeletedAt?: number | null };
    };
    expect(typeof originalBody.sketch?.gistDeletedAt).toBe("number");
  });

  test("作品ページは最後の版と過去の版を見せ続け、削除されたことを言う", async ({
    page,
    request,
    browser,
  }) => {
    const { id } = await frozenSketch(page, request, "見せ続ける作品");
    // 凍結に気付かせる (保存の操作から)。
    await typeIntoEditor(page, sketchCode("NEVER_SAVED"));
    await page.locator("#save").click();
    await expect(page.locator("#frozen-banner")).toBeVisible();

    const viewer = await browser.newContext({ baseURL: WEB_ORIGIN });
    const viewerPage = await viewer.newPage();
    try {
      await viewerPage.goto(`/@${FAKE_VIEWER.login}/${id}`);
      await expect(viewerPage.locator(".sketch-frozen")).toContainText(
        "GitHub 上で削除されました"
      );
      // 最後の版がそのまま出る。凍結の後の変更は載らない。
      await expect(viewerPage.locator(".sketch-code")).toContainText(
        "SECOND_MARKER"
      );
      await expect(viewerPage.locator(".sketch-code")).not.toContainText(
        "NEVER_SAVED"
      );
      // Gist へのリンクは閲覧者には出さない (#445)。作者にも、消えた Gist へは
      // 出さない (辿っても 404 になるだけ — 下で作者として開いて見る)。
      await expect(viewerPage.locator("#sketch-gist")).toBeHidden();

      // 過去の版も開ける (履歴は残す約束)。版はシークバーで行き来する (#399)。
      await viewerPage.locator(".sketch-scrub-range").focus();
      await viewerPage.keyboard.press("Home");
      await expect(viewerPage.locator(".sketch-past")).toBeVisible();
      await expect(viewerPage.locator(".sketch-code")).toContainText(MARKER);
    } finally {
      await viewer.close();
    }

    // 作者にも続きを作る口 (複製) は出さない。編集画面へのリンクは残る (凍結した
    // 中身を開いて、新しいスケッチへ持ち出す道)。
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await expect(page.locator("#sketch-edit-link")).toBeVisible();
    await expect(page.locator("#sketch-copy-button")).toHaveCount(0);
    // 凍結した作品は作者が消せる (#165)。削除はドロワーの区切りの下 (#466)。
    await openSketchDrawer(page);
    await expect(page.locator("#sketch-delete-button")).toBeVisible();
    // 消えた Gist へのリンクは作者にも出さない (辿っても 404 になるだけ)。
    await expect(page.locator("#sketch-gist")).toBeHidden();
  });

  test("凍結した作品をエディタから消すと、作品ページも過去の版も開けなくなる", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);
    await typeIntoEditor(page, sketchCode(MARKER));
    const id = await saveNewSketch(page, "消す作品", "public");
    const firstRevision = await page.request
      .get(`/api/sketches/${id}`)
      .then((r) => r.json() as Promise<{ sketch: { currentRevision: string } }>)
      .then((body) => body.sketch.currentRevision);
    await typeIntoEditor(page, sketchCode("SECOND_MARKER"));
    await saveAgain(page);
    const gistId = await savedGistId(page);

    // 消す前に複製しておく (派生した作品の側から、系譜の表示を見るため)。
    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await openShareMenu(page);
    await page.locator("#sketch-copy-button").click();
    await page.locator("#fork-confirm").click();
    await page.waitForURL(/\/edit\?sketch=/);
    const child = new URL(page.url()).searchParams.get("sketch") ?? "";
    expect(child).not.toBe("");

    await deleteGistOnGitHub(request, gistId);
    await page.goto(`/edit?sketch=${id}`);
    // 開いた時点で GitHub に確かめて凍結に気付く。
    await expect(page.locator("#frozen-banner")).toBeVisible();

    await page.locator("#frozen-delete").click();
    expect(await answerConfirm(page, "削除する")).toContain("取り消せません");
    await page.waitForURL(`**/@${FAKE_VIEWER.login}`);

    expect(
      (await page.request.get(`/@${FAKE_VIEWER.login}/${id}`)).status()
    ).toBe(404);
    expect(
      (
        await page.request.get(
          `/@${FAKE_VIEWER.login}/${id}?rev=${firstRevision}`
        )
      ).status()
    ).toBe(404);
    expect((await page.request.get(`/api/sketches/${id}`)).status()).toBe(404);

    // もう一度消しても成功として返す (押し直し・タブの重複で失敗にしない)。
    const again = await page.request.delete(`/api/sketches/${id}`, {
      headers: { Origin: WEB_ORIGIN },
    });
    expect(again.status()).toBe(200);

    // 派生した作品は、系譜を黙って消さずに「削除された」と言う。
    await page.goto(`/@${FAKE_VIEWER.login}/${child}`);
    await expect(page.locator(".sketch-lineage")).toHaveText(
      "派生元の作品は削除されました"
    );
  });
});

test.describe("作品の削除 (#387 / ADR 0060)", () => {
  test("凍結していない作品を作品ページから消すと、作品は開けなくなり Gist は残る", async ({
    page,
    request,
  }) => {
    await signedInEditor(page);
    await typeIntoEditor(page, sketchCode(MARKER));
    const id = await saveNewSketch(page, "消す作品 (Gist は残る)", "public");
    const gistId = await savedGistId(page);

    await page.goto(`/@${FAKE_VIEWER.login}/${id}`);
    await expect(page.locator("#sketch-actions")).toHaveAttribute(
      "data-ready",
      "true"
    );
    await openSketchDrawer(page);
    await page.locator("#sketch-delete-button").click();
    const deleteMessage = await answerConfirm(page, "削除する");
    expect(deleteMessage).toContain("取り消せません");
    // 凍結していない作品の確認文は、Gist が残ることを言う (ADR 0060)。
    expect(deleteMessage).toContain("GitHub の Gist は残ります");
    await page.waitForURL(`**/@${FAKE_VIEWER.login}`);

    expect(
      (await page.request.get(`/@${FAKE_VIEWER.login}/${id}`)).status()
    ).toBe(404);
    expect((await page.request.get(`/api/sketches/${id}`)).status()).toBe(404);

    // p5stage は利用者の GitHub に手を出さない。Gist はそのまま残る。
    const gist = await request.get(`${FAKE_GITHUB_ORIGIN}/gists/${gistId}`, {
      headers: { Authorization: "Basic e2e" },
    });
    expect(gist.status()).toBe(200);

    // 残った Gist から作品を作り直させない (tombstone が Gist を持ち続ける)。理由の分かる
    // 409 で断り、消した作品へ版を書き戻さない。
    const adopted = await page.request.post("/api/sketches/adopt", {
      headers: { Origin: WEB_ORIGIN, "Content-Type": "application/json" },
      data: { gist: gistId },
    });
    expect(adopted.status()).toBe(409);
    expect(await adopted.json()).toMatchObject({ error: "deleted_sketch" });
    expect((await page.request.get(`/api/sketches/${id}`)).status()).toBe(404);
  });

  test("エディタの「作品について」の末尾から、開いている作品を消せる", async ({
    page,
  }) => {
    await signedInEditor(page);
    // 保存していない内容には消す作品が無い。削除の節を出さない。作品メニューにも
    // 削除は無い (ドロワーの末尾だけ — ADR 0099 決定 6)。
    await openSketchInfo(page);
    await expect(page.locator("#sketch-delete-button")).toBeHidden();
    await closeSketchInfo(page);
    await openWorkMenu(page);
    await expect(page.locator("#work-menu")).not.toContainText("削除");
    await page.keyboard.press("Escape");

    await typeIntoEditor(page, sketchCode(MARKER));
    const id = await saveNewSketch(page, "ドロワーから消す作品", "public");

    await openSketchInfo(page);
    await page.locator("#sketch-delete-button").click();
    const editorDeleteMessage = await answerConfirm(page, "削除する");
    expect(editorDeleteMessage).toContain("取り消せません");
    expect(editorDeleteMessage).toContain("GitHub の Gist は残ります");
    await page.waitForURL(`**/@${FAKE_VIEWER.login}`);

    expect((await page.request.get(`/api/sketches/${id}`)).status()).toBe(404);
  });
});
