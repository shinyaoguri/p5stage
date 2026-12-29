/**
 * E2E から見たエディタの操作。
 *
 * 掴み方は表示名ではなく構造で決める。`data-file` / `data-setting-key` は
 * そのために振ってあるもので (1-3 / 1-5)、ラベルの言い回しを変えただけで
 * テストが落ちないようにする。
 */

import { randomUUID } from "node:crypto";

import {
  expect,
  request,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Frame,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";

import {
  FAKE_LOGIN_COOKIE,
  FAKE_OLDER_REVISIONS_PATH,
  FAKE_SECOND_VIEWER,
  FRESH_LOGIN_PREFIX,
} from "./fake-github/viewer";
import { E2E_TERMS_VERSION, TERMS_ACCEPT_PATH } from "./legal";
import { FAKE_GITHUB_ORIGIN, WEB_ORIGIN } from "./origins";

/** ランナーが `srcdoc` で作るスケッチ文書の URL。 */
const SKETCH_FRAME_URL = "about:srcdoc";

/** エディタを開き、最初の実行が画面に出るまで待つ。 */
export async function openEditor(page: Page): Promise<void> {
  await page.goto("/edit");
  await expectGeneration(page, 1);
}

/** 実行・停止ボタン (画面上部中央)。 */
export function runButton(page: Page): Locator {
  return page.locator("#run");
}

/**
 * 指定の世代が画面に出るまで待つ。
 *
 * `data-generation` が進むのは、本体 → ランナーの `run` に対してランナーが
 * `rendered` を返したときだけ。つまりこれを待つことが、双方向のハンドシェイクが
 * 通ったことの確認になる (ADR 0007)。
 *
 * `実行 #n` の文字を消した後も、待ち合わせの材料は要る (#41 の 6)。文字ではなく
 * 属性を見るので、意匠を変えてもここは落ちない。
 */
export function expectGeneration(page: Page, gen: number): Promise<void> {
  return expect(runButton(page)).toHaveAttribute(
    "data-generation",
    String(gen)
  );
}

/** 実行 iframe (本体が置く 1 枚。中身は別オリジンのランナー)。 */
export function previewFrame(page: Page): Locator {
  return page.locator("#stage iframe.preview-frame");
}

/** ランナー文書。別オリジンなので、掴んだ後にできるのは evaluate だけ。 */
export function runnerFrame(page: Page, previewOrigin: string): Frame {
  const frame = page
    .frames()
    .find((candidate) => candidate.url().startsWith(previewOrigin));
  if (frame === undefined) {
    throw new Error(`ランナー文書が見つかりません (${previewOrigin})`);
  }
  return frame;
}

/**
 * スケッチが canvas を描いているか。
 *
 * ランナーはダブルバッファで 2 枚のフレームを持ち、表示していない方は
 * `srcdoc` を空にして止める。どちらが表に出ているかは演出の途中で入れ替わるので、
 * 「中身のあるフレームが 1 つでもあるか」で見る。
 */
export async function hasSketchCanvas(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    if (frame.url() !== SKETCH_FRAME_URL) continue;
    try {
      if ((await frame.locator("canvas").count()) > 0) return true;
    } catch {
      // 差し替えの途中でフレームが外れた。次の呼び出しで見直す。
    }
  }
  return false;
}

/**
 * Monaco の編集ショートカットで使う修飾キー。
 *
 * Monaco は `navigator.userAgent` を見て割り当てを変える (mac は ⌘、他は Ctrl)。
 * Playwright の Desktop Chrome は **Windows の userAgent を名乗る**ので、
 * 手元が mac でも効くのは Ctrl 側になる。Playwright の `ControlOrMeta` は
 * 実行中の OS で決まるため、mac で走らせると Monaco の判定とずれる。
 * Monaco と同じ材料 (userAgent) から引いて、どちらでも同じテストが通るようにする。
 *
 * 実行ショートカット (⌘/Ctrl+Enter) だけは本体が keydown を直接見て両方を
 * 受け付けるので (run-shortcut.ts)、そちらは `ControlOrMeta` のままでよい。
 */
export async function editorModifier(page: Page): Promise<"Meta" | "Control"> {
  const isMac = await page.evaluate(() =>
    navigator.userAgent.includes("Macintosh")
  );
  return isMac ? "Meta" : "Control";
}

/**
 * いま開いているファイルの内容を丸ごと書き換える。
 *
 * Monaco は括弧と引用符を自動で閉じ、閉じ側を打つと自動挿入ぶんを乗り越える。
 * 釣り合いの取れた 1 行はそのまま入るが、**改行を挟むブロック**は自動インデントと
 * 閉じ括弧の位置がずれる。E2E から流し込むコードは 1 行で書ける形に留める。
 */
export async function typeIntoEditor(page: Page, code: string): Promise<void> {
  const modifier = await editorModifier(page);
  await page.locator("#editor .view-lines").click();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.press("Delete");
  await page.keyboard.type(code);
}

/**
 * いま開いているファイルの内容を、そのままの形で丸ごと置き換える。
 *
 * `typeIntoEditor` と違い、1 キーずつ打たずにまとめて入れるので、括弧・引用符・HTML タグの
 * 自動補完と改行の自動インデントが働かない。複数行や HTML の文書を流し込みたいときに使う。
 */
export async function replaceEditorContent(
  page: Page,
  text: string
): Promise<void> {
  const modifier = await editorModifier(page);
  await page.locator("#editor .view-lines").click();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(text);
}

/**
 * 描かれている最終行の上端の位置。行がまだ無ければ null。
 *
 * Monaco は字句の色付けが裏で終わると、行の要素を新しいものへ差し替える (`replaceWith`)。
 * `Locator.boundingBox()` は要素を見つけてから別の往復で測るので、間に差し替わると、行は
 * 見えていても null になる (#1178)。差し替わらない `#editor` を起点に、探すのと測るのを
 * ページの中の 1 回の処理で済ませる。
 */
export function lastLineTop(page: Page): Promise<number | null> {
  return page.locator("#editor").evaluate((editor) => {
    const line = [...editor.querySelectorAll(".view-line")].at(-1);
    return line ? line.getBoundingClientRect().top : null;
  });
}

/** Monaco が末尾へスクロールし終えるのを待ち、落ち着いた最終行の上端の位置を返す。 */
export async function settledLastLineTop(page: Page): Promise<number> {
  await page.evaluate(() => document.fonts.ready);
  let top: number | null = null;
  await expect
    .poll(async () => {
      const previous = top;
      top = await lastLineTop(page);
      return top !== null && top === previous;
    })
    .toBe(true);
  return top!;
}

/**
 * ホバーの吹き出し。
 *
 * `.monaco-hover` は行番号側 (グリフ) にも常駐していて、隠れている間は
 * `.hidden` が付く。中身のホバーだけを掴む。
 */
export function editorHover(page: Page): Locator {
  return page.locator(".monaco-hover:not(.hidden)");
}

/**
 * 識別子にホバーして吹き出しを出す。
 *
 * 型定義は動的 import で遅れて届くので、出るまで待つ形で書く
 * (e2e/completion.spec.ts と同じ事情)。
 */
export async function hoverIdentifier(page: Page, name: string): Promise<void> {
  await expect(async () => {
    await page
      .locator("#editor .view-lines")
      .getByText(name, { exact: true })
      .last()
      .hover();
    await expect(editorHover(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
}

/**
 * ログインする (Phase 2-7)。
 *
 * 認可のやり取りは偽 GitHub が受ける (`fake-github/server.ts` / ADR 0013)。**押す順序も
 * 含めて本物と同じ道**を通る — 同意を読んでから GitHub へ進み、`state` を持って戻り、
 * `__Host-` の cookie でログイン済みになる。
 */
export async function login(page: Page): Promise<void> {
  // ログイン状態を引き終わるまで待つ。引き終える前は「まだ分からない」状態の姿で、
  // ログインの導線が出てよい時点はここでしか分からない (#51)。
  await expect(
    page.locator(".account-panel[data-ready='true']")
  ).toBeAttached();
  await openAccountMenu(page);
  await page.locator("#login").click();
  // ここはリンク (トップレベル遷移で cookie を確実に載せるため)。
  await completeLogin(page, () =>
    page.locator("#login-consent .account-consent-proceed").click()
  );

  // completeLogin はコールバックの応答で戻るので、戻り先への遷移はまだ着地していない
  // ことがある (#1036)。戻り先が同じ URL (/edit → /edit) だと URL でも見分けられない。
  // ログイン前の画面にはログアウトが出ないので、出たことを**戻り先に着いた**印にする。
  await expect(page.locator("#logout:not([hidden])")).toBeAttached();
  // エディタの組み上げはログイン状態の取得と互いに待たずに走る (edit.astro の
  // initAccount)。実行ボタンは名前を入れる直前に作られ、そこから最初の実行までは
  // 待ちを挟まない。これを待たずに名前を打つと、後から入る名前に上書きされる。
  if ((await page.locator("#editor-root").count()) > 0) {
    await expect(runButton(page)).toBeAttached();
  }
  await expect(accountMenuToggle(page)).toBeVisible();
}

/** 利用規約への同意の画面か。英語と日本語 (`/ja/`) のどちらも。 */
function isTermsAccept(url: string | URL): boolean {
  const { pathname } = new URL(url, WEB_ORIGIN);
  return pathname.replace(/^\/ja(?=\/)/, "") === TERMS_ACCEPT_PATH;
}

/** OAuth のコールバック。ここが返す 302 の行き先で、同意の画面を挟むかが分かる。 */
const CALLBACK_PATH = "/api/auth/callback";

const settingsSynced = new WeakSet<BrowserContext>();

/** このブラウザでは、エディタの設定をアカウントで揃える。ログインの前に呼び、使い捨ての利用者で使う。 */
export function useSyncedSettings(page: Page): void {
  settingsSynced.add(page.context());
}

/**
 * エディタの設定をアカウントで揃えない (#1571)。
 *
 * ほとんどのテストは同じ利用者で並んで走る。揃えると、1 つのテストが変えた公開範囲の既定や文字の
 * 大きさが、ほかのテストのエディタにも効く。ログインしていないときの答えを返して止める。
 * `route` を使わないのは、使うとブラウザのキャッシュが切れるため。
 */
async function keepSettingsLocal(page: Page): Promise<void> {
  if (settingsSynced.has(page.context())) return;
  await page.context().addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, init) =>
      input === "/api/users/me/editor-settings"
        ? Promise.resolve(globalThis.Response.json(null))
        : original.call(window, input, init);
  });
}

/**
 * ログインを始める操作 (`start`) を踏み、認可から戻った先が**利用規約への同意の画面**
 * なら同意して戻り先へ進む (#290 / ADR 0045)。
 *
 * E2E は規約の版を入れた状態で回すので (`e2e/legal.ts`)、今の版に同意していない人は
 * コールバックの後に `/terms/accept` を挟む。手元の E2E は D1 を実行間で持ち越すため、
 * 同じ人でも**初回だけ挟み、2 回目からは挟まない**。どちらになるかは、画面の様子では
 * なくコールバックの応答 (302 の `Location`) で決める — 画面で待つと、遷移が着地する
 * 前の元のページを「挟まなかった」と読み違える。
 *
 * 並列に走る spec が同じ人で同時に初回のログインをすると、コールバックが `/terms/accept`
 * を指した後、その画面が答えるまでの間に**別の worker が同じ人の同意を済ませる**ことがある。
 * 同意の記録は冪等 (`ON CONFLICT DO NOTHING`) なので書き込みはぶつからないが、同意済みの人に
 * 同意の画面は描かれず、`next` へ 303 で送り返される (#747)。なので同意の画面の**文書の応答**で
 * 分ける — 200 なら同意して進み、送り返されたら押さずにその先へ着くのを待つ。画面の様子
 * (`/terms/accept` 以外の URL か) では分けない。送り返されるときブラウザは `/terms/accept` を
 * 一度も確定させないので、遷移が着地する前の元のページでも「離れた」と読めてしまう。
 *
 * ログインを踏む spec は `login()` を通らなくても、ここを通して同意の画面を越える
 * (サイトのヘッダー・招待ページ・認可のエンドポイントを直に開く経路など)。
 */
export async function completeLogin(
  page: Page,
  start: () => Promise<unknown>
): Promise<void> {
  await keepSettingsLocal(page);
  const callback = page.waitForResponse(
    (response) => new URL(response.url()).pathname === CALLBACK_PATH
  );
  // 同意の画面はコールバックの 302 を追ってすぐ要求されるので、`start` の前から待ち受ける。
  // 同意の画面を挟まない経路では来ないまま終わるので、待ちの失敗は拾わずに捨てる。
  const termsPage = page.waitForResponse(
    (response) =>
      isTermsAccept(response.url()) && response.request().isNavigationRequest()
  );
  termsPage.catch(() => undefined);
  await start();
  const location = (await callback).headers()["location"] ?? "";
  if (!isTermsAccept(location)) return;

  const terms = await termsPage;
  if (terms.status() === 200) {
    await acceptOnTermsPage(page);
    await page.waitForURL((url) => !isTermsAccept(url));
    return;
  }
  // 別の worker が先に同意を済ませた。同意の画面が送り返した先へ着くのを待つ。
  const next = new URL(terms.headers()["location"] ?? "/", WEB_ORIGIN);
  await page.waitForURL(next.href);
}

/**
 * 同意の画面で「同意して進む」を押す (#290)。同意の画面が描かれている (同意の画面の
 * 文書が 200 で返った) ときに呼ぶ。同意済みの人は送り返されて画面が出ないので、ログインの
 * 途中で呼ぶ場合は `completeLogin` に任せる (#747)。
 *
 * ボタンの働きはページの `<script>` (module) が付ける。**ボタンが見えた時点では
 * まだ付いていないことがある** — 並列に走る E2E で読み込みが遅れると、押しても何も
 * 起きずに同意の画面に留まる。module は DOMContentLoaded の前に実行され終わるので、
 * それを待ってから押す。
 */
export async function acceptOnTermsPage(page: Page): Promise<void> {
  await expect(page.locator("#terms-accept-page")).toBeVisible();
  await page.waitForLoadState("domcontentloaded");
  await page.locator("#terms-accept").click();
}

/**
 * スクリプトを使わずに同意の画面を越える (#290)。**JS を切った spec のためのもの**。
 *
 * 同意の画面のボタンはスクリプトで同意の API を叩くので、JS が無いと押しても進まない。
 * 同じ API をブラウザ文脈の cookie で直に叩き、同意の画面の `next` へ進む。
 * 同意の画面に居ないとき (同意済み) は何もしない。
 */
export async function acceptTermsWithoutScript(page: Page): Promise<void> {
  const current = new URL(page.url());
  if (!isTermsAccept(current)) return;
  const response = await page.request.post("/api/terms/acceptances", {
    headers: { Origin: WEB_ORIGIN },
    data: { version: E2E_TERMS_VERSION },
  });
  expect(response.status()).toBe(204);
  await page.goto(current.searchParams.get("next") ?? "/edit");
}

/**
 * 次のログインで偽 GitHub が通す人を、使い捨ての利用者 (`e2e-fresh-<乱数>`) にする。
 * 返り値はその人の login。ログインはしない (ログインの踏み方を呼ぶ側が決めるとき用)。
 */
export async function useFreshViewer(page: Page): Promise<string> {
  const login = `${FRESH_LOGIN_PREFIX}${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  await page
    .context()
    .addCookies([
      { name: FAKE_LOGIN_COOKIE, value: login, url: FAKE_GITHUB_ORIGIN },
    ]);
  return login;
}

/**
 * 使い捨ての利用者でログインする (#290)。返り値はその人の login。
 *
 * 呼ぶたびに**新しい人**になる (`e2e-fresh-<乱数>` — `fake-github/viewer.ts`)。D1 を
 * 実行間で持ち越しても、まだ利用規約に同意していない人を毎回作れる。
 *
 * 同意の画面は**越えない** (越えるかどうかがテストの主題なので、呼ぶ側が扱う)。
 * 戻り先の画面 (同意の画面) に着くまで待って返す。
 */
export async function loginAsFreshViewer(
  page: Page,
  localeBase = ""
): Promise<string> {
  const login = await useFreshViewer(page);
  await expect(
    page.locator(".account-panel[data-ready='true']")
  ).toBeAttached();
  await openAccountMenu(page);
  await page.locator("#login").click();
  await page.locator("#login-consent .account-consent-proceed").click();
  await expect(page).toHaveURL(
    (url) => url.pathname === localeBase + TERMS_ACCEPT_PATH
  );
  return login;
}

/**
 * 2 人目の利用者 (`FAKE_SECOND_VIEWER`) でログインする (#201)。
 *
 * 利用者ごとに数える状態 (いいねの頻度の上限) を使い切るテストのためのもの。並列に
 * 走るほかのテストの利用者 (`FAKE_VIEWER`) を巻き込まない。偽 GitHub は認可画面への
 * 要求に付いた cookie で誰を通すかを決める。cookie はこのテストのブラウザ文脈にだけ
 * 置かれる。
 */
export async function loginAsSecondViewer(page: Page): Promise<void> {
  await page.context().addCookies([
    {
      name: FAKE_LOGIN_COOKIE,
      value: FAKE_SECOND_VIEWER.login,
      url: FAKE_GITHUB_ORIGIN,
    },
  ]);
  await login(page);
}

/** 本人判定を待つ。見出しの編集ボタンにも data-own-tab があるので、タブ列に絞る。 */
export async function unlistedTab(page: Page): Promise<Locator> {
  await expect(page.locator("main[data-own-tabs-ready='true']")).toBeAttached();
  return page
    .getByRole("navigation", { name: "プロフィールの表示", exact: true })
    .locator("[data-own-tab]", { hasText: "限定公開" });
}

/**
 * アカウントメニューの開閉ボタン (#87 の段階 2)。
 *
 * **ログインしていなくても同じボタン**。ログインすると人のアイコンがアバターに
 * 替わるだけで、押す場所は動かない。
 */
export function accountMenuToggle(page: Page): Locator {
  return page.locator("#account-menu-toggle");
}

/**
 * 帯の右端のメニュー (アカウントと「その他」— ADR 0099 決定 5) を開く。作品ページと
 * エディタで同じ部品。
 *
 * 開いているときに押し直すと閉じてしまうので、**閉じているときだけ押す**。器はネイティブの
 * `popover` で、開いているかは `:popover-open` で見る (`aria-expanded` は DOM の属性に出ない)。
 */
export async function openAccountMenu(page: Page): Promise<void> {
  const menu = page.locator("#account-menu");
  if (await menu.evaluate((element) => element.matches(":popover-open"))) {
    return;
  }
  await accountMenuToggle(page).click();
  await expect(menu).toBeVisible();
}

/**
 * 下書きを戻さずに、テンプレートから新しいスケッチを書き始める (ADR 0115 決定 4)。
 *
 * エディタに「新しいスケッチ」は無い。保存済みの作品から次の作品へ移るテストは、
 * 下書きを捨てた後の移り先 (`/edit?new`) を直接開く。
 */
export async function startFreshSketch(page: Page): Promise<void> {
  await page.goto("/edit?new");
  await expectGeneration(page, 1);
}

/**
 * 帯の「情報」のパネル (#712 / ADR 0110 決定 3)。作品ページとエディタで同じ id。説明・作者・
 * データと、履歴・関連作品・Gist・削除 / 通報がこの中にあり、開くまで見えない。
 */
export function infoPanel(page: Page): Locator {
  return page.locator("#sketch-info");
}

export async function openInspector(
  page: Page,
  tab: "work" | "view" | "assets" | "reference" | "readme" = "work"
): Promise<void> {
  const dock = page.locator("#inspector");
  if (await dock.isHidden()) await page.locator("#inspect-open").click();
  await expect(dock).toBeVisible();
  if ((await dock.getAttribute("data-tab")) !== tab)
    await page.locator(`#inspect-tab-${tab}`).click();
  await expect(dock).toHaveAttribute("data-tab", tab);
}

/** 作品ページではポップオーバー、エディタでは一枚のパネル内にある。 */
export async function openInfoPanel(page: Page): Promise<Locator> {
  const panel = infoPanel(page);
  if (await page.locator("#editor-root").count()) {
    await openInspector(page);
    await panel.scrollIntoViewIfNeeded();
  } else await page.locator("#sketch-info-toggle").click();
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * 作品ページの「履歴」「関連作品」のドロワーを、「情報」から開く。
 *
 * **項目はマウスで押さず、フォーカスして Enter で押す (#758)。** 「情報」のパネルは実行
 * iframe (別オリジン = 別プロセス) の上に開く。開いた直後にマウスで押すと、ブラウザが
 * 入力の行き先を決める当たり判定がまだパネルを描く前のフレームのままで、押下が下の
 * iframe へ届くことがある (負荷の高い並列実行でまれに起きる)。そのとき本体の文書には
 * イベントが来ないので Playwright は押せたものとみなし、iframe にフォーカスが移ったことで
 * パネルが閉じ (`window` の `blur` — scripts/sketch/info-popover.ts)、ドロワーは開かない。
 * キーはフォーカスのある文書へ届くので、この競合が無い。ボタンの起動として `click` が
 * 出るので、ページ側はマウスで押したときと同じ処理を通る。
 */
export async function openSideDrawer(
  page: Page,
  kind: "history" | "related"
): Promise<Locator> {
  const panel = await openInfoPanel(page);
  await panel.locator(`#sketch-${kind}-open`).press("Enter");
  const drawer = page.locator(`#sketch-${kind}`);
  await expect(drawer).toBeVisible();
  await expect(panel).toBeHidden();
  return drawer;
}

/** 作品情報の「サムネイル」の行のボタン (#891 / ADR 0135)。 */
export function thumbnailButton(page: Page): Locator {
  return page.locator("#sketch-thumbnail-button");
}

/** 撮影モードの覆い。`data-state` が段階 (off / ready / recording / saving)。 */
export function captureOverlay(page: Page): Locator {
  return page.locator("#thumbnail-capture");
}

/**
 * 作品情報の「サムネイル」から撮影モードに入る (#891 / ADR 0135)。覆いを返す。
 *
 * ボタンはマウスで押さず、フォーカスして Enter で押す。「情報」のパネルは実行 iframe の
 * 上に開くので、開いた直後のマウスの押下が iframe へ届くことがある (`openSideDrawer` と同じ
 * 理由 — #758)。
 */
export async function enterCaptureMode(page: Page): Promise<Locator> {
  await openInfoPanel(page);
  const button = thumbnailButton(page);
  await expect(button).toBeEnabled();
  await button.press("Enter");
  const overlay = captureOverlay(page);
  await expect(overlay).toHaveAttribute("data-state", "ready");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  return overlay;
}

/** 作者の登録 (`?auto=1` の付かない送信) の応答を待つ。 */
export function registrationResponse(
  page: Page,
  kind: "thumbnail" | "motion"
): Promise<Response> {
  const path = new RegExp(`^/api/sketches/[^/]+/${kind}$`);
  return page.waitForResponse((response) => {
    if (response.request().method() !== "POST") return false;
    const url = new URL(response.url());
    return path.test(url.pathname) && !url.searchParams.has("auto");
  });
}

/**
 * 撮影モードでそのコマを登録する (#891)。登録された識別子を返す。
 *
 * `tap` は覆いをマウスで押す (利用者の操作そのもの)。`key` は覆いにフォーカスがある状態の
 * Enter で、ほかのテストの前準備に使う (押下の行き先の揺れが無い)。
 */
export async function registerThumbnail(
  page: Page,
  how: "tap" | "key" = "key"
): Promise<string> {
  const overlay = await enterCaptureMode(page);
  const upload = registrationResponse(page, "thumbnail");
  if (how === "key") {
    await page.keyboard.press("Enter");
  } else {
    await overlay.click();
  }
  const response = await upload;
  expect(response.status()).toBe(201);
  await expect(overlay).toBeHidden();
  const body = (await response.json()) as { thumbnail?: unknown };
  if (typeof body.thumbnail !== "string") {
    throw new Error("登録の応答にサムネイルの識別子がありません");
  }
  return body.thumbnail;
}

/**
 * 作品ページの版と反応の札を出す (#505)。札は手を動かした時だけ出て、しばらくで消える
 * (消えている間は押せない)。押す前に帯の上でポインタを動かす — 帯は本体の文書なので
 * その場で出る (作品の上の動きはランナーの知らせで少し遅れて届く)。
 */
export async function wakeSketchCards(page: Page): Promise<void> {
  const bar = await page.locator(".sketch-bar").boundingBox();
  if (bar === null) throw new Error("作品ページの帯が見えていません");
  const y = bar.y + bar.height / 2;
  // 帯の真ん中は作品の題と作者 (押しても何も起きない所)。
  await page.mouse.move(bar.x + bar.width / 2, y);
  await page.mouse.move(bar.x + bar.width / 2 + 2, y);
  await expect(page.locator(".sketch-page")).toHaveAttribute(
    "data-cards",
    "shown"
  );
}

/** 開いている確認の問い (`scripts/ui/confirm-dialog.ts` — #471)。 */
export function confirmDialog(page: Page): Locator {
  return page.locator("dialog.confirm-dialog[open]");
}

/**
 * 確認の問いが出るのを待ち、`answer` の名前のボタンで答える。問いの文 (見出し・本文・
 * 箇条) を返す。サイトはネイティブの `confirm` を使わない (#471) ので、`page.on("dialog")`
 * ではなくこれで答える。
 */
export async function answerConfirm(
  page: Page,
  answer: string | RegExp
): Promise<string> {
  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  const text = await dialog.innerText();
  await dialog
    .getByRole("button", { name: answer, exact: typeof answer === "string" })
    .click();
  return text;
}

/**
 * ログアウトする。
 *
 * **ログアウトのボタンはアカウントメニューの中にある。** アバターを押すこと自体は
 * メニューを開くだけで、押しただけでセッションは切れない。
 */
export async function logout(page: Page): Promise<void> {
  await accountMenuToggle(page).click();
  await page.locator("#logout").click();
}

/** 保存の状態の言葉 (ADR 1461)。保存済みの間は、乗せるまで見えない。 */
export function saveStatus(page: Page): Locator {
  return page.locator("#save-state .save-state-text");
}

/**
 * 保存の状態。右のパネルの見出しにある (ADR 1461)。
 *
 * 状態は 2 つの属性から読む — `data-gist` が「Gist に載っているか」、
 * `data-save-status` が「手元に送っていない変更があるか / 送っている最中か」。
 * 印と言葉ではなくこちらを見る。
 */
export function saveState(page: Page): Locator {
  return page.locator("#save-state");
}

/** 実行を待たずに今すぐ送る (⌘/Ctrl + S)。「保存」ボタンは無い (ADR 1461)。 */
export async function saveNow(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+s");
}

/**
 * 下書きを端末に退避した印。帯に別の印は無く、保存の状態の説明に畳まれている
 * (ADR 0099 決定 6)。時刻は `data-draft-saved-at` から読む。退避していない
 * 間はこの locator に当たる要素が無い (`toBeHidden` が通る)。
 */
export function draftIndicator(page: Page): Locator {
  return page.locator("#save-state[data-draft-saved-at]");
}

/**
 * 保存先の Gist を開くリンク (Gist が付いている間だけ出る)。
 *
 * 行き先は帯の「情報」の中 (ADR 0110 決定 3)。**閉じていても DOM には居る**ので、
 * href を読むだけならメニューを開かなくてよい。掴むのは名前ではなく id
 * (意匠と言い回しから切り離す)。
 */
export function gistLink(page: Page): Locator {
  return page.locator("#sketch-gist");
}

/** 直すまで続く条件を示す警告アイコン (出ている条件が無ければ隠れている)。 */
export function warningIndicator(page: Page): Locator {
  return page.locator("#warnings");
}

/** 作品の名前 (インスペクタ内の入力欄)。 */
export function projectName(page: Page): Locator {
  return page.locator("#project-name");
}

/**
 * 作品の名前を付け替える。
 *
 * `fill` ではなく打ち込むのは、`input` イベントを 1 文字ずつ起こして**普段どおりの
 * リネーム**を踏むため (`fill` は 1 回しか起こさない)。
 */
export async function setProjectName(page: Page, name: string): Promise<void> {
  await openInspector(page);
  const input = projectName(page);
  await input.click();
  await input.press("ControlOrMeta+a");
  await input.pressSequentially(name);
  await expect(input).toHaveValue(name);
}

/**
 * 新しく作る作品の公開範囲を決める (#87 の段階 5)。
 *
 * 保存では尋ねられないので、押す前に設定で決めておく。**押した時点の設定**が読まれる
 * ので、ここで変えた値がそのまま次に作る作品へ効く。
 */
export async function setDefaultVisibility(
  page: Page,
  visibility: "public" | "unlisted"
): Promise<void> {
  await openSettings(page);
  const control = await settingControl(page, "defaultVisibility");
  await control.selectOption(visibility);
  // ドロワーを出したままにしない (保存ボタンは中央にあるが、開いたドロワーは視界を塞ぐ)。
  await settingsDrawer(page).locator(".settings-panel-close").click();
  await expect(settingsDrawer(page)).toBeHidden();
}

/**
 * 初回の保存。作品 ID を返す。
 *
 * **何も尋ねられない** (#87 の段階 5)。名前は画面上部の入力欄が、公開範囲は設定が、
 * それぞれ押す前から持っている。
 */
export async function saveNewSketch(
  page: Page,
  title: string,
  visibility: "public" | "unlisted"
): Promise<string> {
  // 名前は画面上部の入力欄が常時持つ (#41 の 3)。
  await setProjectName(page, title);
  // 既定 (限定公開) を求めているだけなら設定は触らない。**既定が限定公開で
  // あること自体は単体テストが固定している** (settings.test.ts)。
  if (visibility !== "unlisted") await setDefaultVisibility(page, visibility);
  await page.locator("#save").click();

  await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");

  // 保存できると URL に作品 ID が載る (open-sketch.ts)。
  const id = new URL(page.url()).searchParams.get("sketch");
  if (id === null) throw new Error("保存後の URL に作品 ID がありません");
  return id;
}

/** 区切りを待つ上限。保存の無い時間 (8 秒) + 作者がいる間に見に起きる間隔 (4 秒) + 揺れ。 */
const SEAL_WAIT_MS = 20_000;

/**
 * 作者がエディタで保存した最新の版に、編集の回の区切りが付くのを待つ (#679 / ADR 0108)。
 *
 * エディタで保存した版は、区切りが付くまで作者以外に見えない。保存の直後に**作者以外として**
 * 中身を確かめるテストは、先にこれを呼ぶ。エディタを開いたままなら、保存の無い時間
 * (`EDIT_SEAL_IDLE_SECONDS` — playwright.config.ts) が過ぎたところで区切りが付く。
 * 閉じていればその場で付く。
 *
 * 観測は今の版の API。作者 (`page` のセッション) には最新を、cookie の無い要求には作品の顔を
 * 返すので、両者が揃うまで待つ。区切りそのものの振る舞いは `edit-session.spec.ts` が確かめる。
 *
 * **待つぶんだけテストの枠も延ばす。** 1 回で既定の 30 秒の大半を使うので、延ばさないと、2 回待つ
 * テストが少し混んだだけで時間切れになる (`revision-scrub.spec.ts` が CI で落ちていた)。
 */
export async function waitForSeal(page: Page, sketchId: string): Promise<void> {
  test.setTimeout(test.info().timeout + SEAL_WAIT_MS);
  const head = async (context: APIRequestContext) => {
    const response = await context.get(
      `${WEB_ORIGIN}/api/sketches/${sketchId}/head`
    );
    expect(response.ok()).toBe(true);
    return ((await response.json()) as { revision: string | null }).revision;
  };
  const latest = await head(page.request);
  expect(latest).not.toBeNull();
  const anonymous = await request.newContext();
  try {
    await expect
      .poll(() => head(anonymous), { timeout: SEAL_WAIT_MS })
      .toBe(latest);
  } finally {
    await anonymous.dispose();
  }
}

/**
 * 2 回目以降の保存 (尋ねられることは無い)。**保存すべきものがある状態で呼ぶ**。
 *
 * 押す前に `saved` が外れていることを確かめるのは、前回の保存と区別するため。
 * それを見ないと押す前の状態のまま通ってしまう。外れた後の状態は経緯で変わる
 * (編集後なら `dirty`、Gist を外した後なら `unsaved`) ので、外れたことだけを見る。
 */
export async function saveAgain(page: Page): Promise<void> {
  await openInspector(page);
  await expect(saveState(page)).not.toHaveAttribute(
    "data-save-status",
    "saved"
  );
  await saveNow(page);
  await expect(saveState(page)).toHaveAttribute("data-save-status", "saved");
}

/** 帯の「共有」のメニューを開く (開いていれば何もしない — 押し直すと閉じる)。 */
export async function openShareMenu(page: Page): Promise<void> {
  if (await page.locator("#inspector").count()) {
    await openInspector(page);
    return;
  }
  const toggle = page.locator("#share-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(page.locator("#share-menu")).toBeVisible();
}

/**
 * 「共有」から公開範囲を選ぶ (#711 / ADR 0110 決定 2)。エディタと作品ページで同じ。
 * 確認に同意し、その文面を返す。
 */
export async function switchVisibility(
  page: Page,
  next: "public" | "unlisted"
): Promise<string> {
  await openShareMenu(page);
  await page.locator(`#share-visibility-${next}`).click();
  const message = await answerConfirm(
    page,
    next === "public" ? "公開にする" : "限定公開にする"
  );
  if (await page.locator("#inspector").count())
    await expect(page.locator("#share-menu")).toBeVisible();
  else await expect(page.locator("#share-menu")).toBeHidden();
  return message;
}

/**
 * ライブを始める (#691 / ADR 0108)。
 *
 * 作者が保存済みの作品をエディタで開いても在席するだけで、ライブにはならない
 * (ADR 0037 決定 1 の自動開始は覆った)。「共有」のメニューの項目を押し、サーバが
 * ライブ中と答えるまで (`data-broadcast="connected"`) 待つ。選択はタブの
 * `sessionStorage` に残るので、同じタブの再読み込みでは続くが、**別のタブ (新しい
 * ページ) では始め直す**。
 */
export async function startLive(page: Page): Promise<void> {
  await openShareMenu(page);
  const item = page.locator("#share-live");
  await expect(item).toContainText("ライブを始める");
  await expect(item).toHaveAttribute("aria-disabled", "false");
  await item.click();
  await expect(page.locator("#share-menu")).toBeVisible();
  await expect(page.locator("#editor-root")).toHaveAttribute(
    "data-broadcast",
    "connected"
  );
}

/** ライブを終える (#691 / ADR 0108)。在席は続くが、ライブの状態は off に戻る。 */
export async function endLive(page: Page): Promise<void> {
  await openShareMenu(page);
  const item = page.locator("#share-live");
  await expect(item).toContainText("ライブを終える");
  await item.click();
  await expect(page.locator("#share-menu")).toBeVisible();
  await expect(page.locator("#editor-root")).toHaveAttribute(
    "data-broadcast",
    "off"
  );
}

/**
 * 出ているトースト (#41 の 5)。
 *
 * 消える動きの最中 (`toast-exit`) は数えない。あれは DOM からまだ外れていないだけで、
 * 利用者にとっては終わった知らせ。`data-type` で絞れる — 色ではなくそちらを見るのは、
 * 意匠を変えてもテストが落ちないようにするため。
 */
export function toasts(
  page: Page,
  type?: "info" | "success" | "error"
): Locator {
  const kind = type === undefined ? "" : `[data-type="${type}"]`;
  return page.locator(`#toast-container .toast${kind}:not(.toast-exit)`);
}

/** ファイルタブ (name はファイル名)。 */
export function fileTab(page: Page, name: string): Locator {
  return page.locator(`#file-tabs [role="tab"][data-file="${name}"]`);
}

/** タブに並んでいるファイル名。 */
export function fileTabNames(page: Page): Locator {
  return page.locator("#file-tabs .file-tab-name");
}

/** ファイルを追加して開く。 */
export async function addFile(page: Page, name: string): Promise<void> {
  await page.locator("#file-tabs .file-tab-add").click();
  const input = page.locator("#file-tabs .file-tab-input");
  await input.fill(name);
  await input.press("Enter");
  await expect(fileTab(page, name)).toHaveAttribute("aria-selected", "true");
}

/** ファイルを開く。 */
export async function openFile(page: Page, name: string): Promise<void> {
  await fileTab(page, name).click();
  await expect(fileTab(page, name)).toHaveAttribute("aria-selected", "true");
}

/** コンソールパネル。出力が 1 件も無いときは丸ごと隠れる。 */
export function consolePanel(page: Page): Locator {
  return page.locator("#console");
}

/** コンソールに出ている行。 */
export function consoleLines(page: Page): Locator {
  return page.locator("#console .console-panel-lines li");
}

/**
 * 保存済みの値を IndexedDB から直に読む。無ければ null。
 *
 * 画面の表示は「書くと決めた」時点で出るので、書けたことを画面越しに待つと
 * 実際の書き込みが着地する前にリロードしてしまう。保存先を直接見て待つ。
 */
function readStored(
  page: Page,
  storeName: string,
  key: string
): Promise<unknown> {
  return page.evaluate(
    ({ storeName, key }) =>
      new Promise<unknown>((resolve, reject) => {
        // バージョンを指定せずに開く (upgrade を起こさず、今ある姿を読む)。
        const request = indexedDB.open("p5stage");
        request.onerror = () => reject(new Error("IndexedDB を開けません"));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(storeName)) {
            db.close();
            resolve(null);
            return;
          }
          const read = db
            .transaction(storeName, "readonly")
            .objectStore(storeName)
            .get(key);
          read.onsuccess = () => {
            db.close();
            resolve(read.result ?? null);
          };
          read.onerror = () => {
            db.close();
            reject(new Error(`${storeName}/${key} を読めません`));
          };
        };
      }),
    { storeName, key }
  );
}

/**
 * 今のタブが開いている保存前の新規の置き場の ID (URL の `?draft=` — ADR 0113 決定 1)。
 *
 * エディタは開いた後に URL を書き換えるので、載るまで待つ。
 */
export async function currentDraftId(page: Page): Promise<string> {
  await expect(page).toHaveURL(/[?&]draft=[\w-]+/);
  return new URL(page.url()).searchParams.get("draft") ?? "";
}

/**
 * 保存済みの下書き。
 *
 * 下書きは作品ごと (#168)、保存前の新規は新規ごと (ADR 0113 決定 1) に持つ。既定では
 * **今エディタが開いている置き場** (URL の `?sketch=` か `?draft=`) の分を読む。
 * 文字列を渡せばその作品の、`{ newId }` を渡せばその新規の分を読む。キーの形の正本は
 * `scripts/draft/draft.ts` の `draftKey`。
 */
export function readStoredDraft(
  page: Page,
  slot?: string | { readonly newId: string } | null
): Promise<unknown> {
  const params = new URL(page.url()).searchParams;
  const target = slot ??
    params.get("sketch") ?? { newId: params.get("draft") ?? "" };
  return readStored(
    page,
    "drafts",
    typeof target === "string" ? `sketch:${target}` : `new:${target.newId}`
  );
}

/**
 * 下書きに保存された 1 ファイルの中身 (既定は `sketch.js`)。エディタのモデルの値
 * (`CodeEditor.getFiles()` = 各 Monaco モデルの `getValue()`) がそのまま保存される。
 *
 * 画面の行 (`.view-lines`) は**モデルの値ではない**: 空白は詰められ、行の DOM は
 * 見た目の順に並ばず、色見本の分の文字が混ざり、再描画の時点で中身が変わる (#369)。
 * エディタの中身を比べるときはこちらを使う。保存は打鍵から遅れる (`draft-store.ts`
 * の `SAVE_DELAY_MS`) ので、`expect.poll` で待つ形で使う。
 */
export async function readDraftFile(
  page: Page,
  name = "sketch.js"
): Promise<string | null> {
  const draft = (await readStoredDraft(page)) as {
    files?: Record<string, string>;
  } | null;
  return draft?.files?.[name] ?? null;
}

/** 保存済みのエディタ設定。 */
export function readStoredSettings(page: Page): Promise<unknown> {
  return readStored(page, "settings", "editor");
}

/**
 * 下書きを全部消す。**保存済みの作品から離れて新しい作品を始めた状態**を作る。
 *
 * 下書きは作品ごと (#168)・新規ごと (ADR 0113) に持つので、`/edit` を開き直せば
 * 作品の下書きは読まれない。それでも消しておくのは、作品を切り替えたときに画面から何が
 * 見えなくなるかを確かめたい場面 (3-5a の参照台帳) で、手元に何も残っていない
 * ことを前提にできるようにするため。
 */
export function clearStoredDraft(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("p5stage");
        request.onerror = () => reject(new Error("IndexedDB を開けません"));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("drafts")) {
            db.close();
            resolve();
            return;
          }
          const remove = db
            .transaction("drafts", "readwrite")
            .objectStore("drafts")
            .clear();
          remove.onsuccess = () => {
            db.close();
            resolve();
          };
          remove.onerror = () => {
            db.close();
            reject(new Error("下書きを消せません"));
          };
        };
      })
  );
}

/**
 * 設定ドロワー (#41 の 4)。
 *
 * ドロワーは開くボタンの中ではなく body 直下にあるので、項目と同じ祖先では指せない。
 */
export const settingsDrawer = (page: Page): Locator =>
  page.locator("#settings-panel-body");

/**
 * 設定パネルを開く。
 *
 * 開くボタンはアカウントメニューの中にある (#87 の段階 5)。操作列に歯車は無い。
 */
export async function openSettings(page: Page): Promise<void> {
  await openAccountMenu(page);
  await page.locator("#settings-toggle").click();
  await expect(settingsDrawer(page)).toBeVisible();
}

/** 設定のパネルの下から、設定のファイルを開く (#1585)。 */
export async function openSettingsFile(
  page: Page,
  name: "editor.json" | "editor.css" | "editor.js"
): Promise<void> {
  await openSettings(page);
  await settingsDrawer(page).locator(`[data-settings-file="${name}"]`).click();
  await expect(fileTab(page, name)).toHaveAttribute("aria-selected", "true");
  await expect(settingsDrawer(page)).toBeHidden();
}

/** 右のパネルのアセットのタブ。 */
export const assetsDrawer = (page: Page): Locator =>
  page.locator("#assets-panel-body");

/** アセットパネルを開く。 */
export async function openAssets(page: Page): Promise<void> {
  await openInspector(page, "assets");
  await expect(assetsDrawer(page)).toBeVisible();
}

/**
 * エディタの作品情報の編集欄 (説明・タグ・AI の関与) を出す。今はドロワーではなく右のパネルの
 * 「作品」のタブ (ADR 0123) なので、タブを出して欄までスクロールする。名前はドロワーだった頃のまま。
 */
export async function openEditDrawer(page: Page): Promise<void> {
  await openInspector(page);
  await expect(page.locator("#sketch-edit")).toBeVisible();
  await page
    .locator(".sketch-drawer-section")
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
}

/** 作品情報の変更が、自動で保存されるまで待つ (ADR 1461)。 */
export async function infoSaved(page: Page): Promise<void> {
  await expect(page.locator("#sketch-edit [data-save-state]")).toHaveAttribute(
    "data-save-state",
    "saved"
  );
}

export async function closeEditDrawer(page: Page): Promise<void> {
  await page.locator("#inspect-close").click();
  await expect(page.locator("#sketch-edit")).toBeHidden();
}

export async function closeAssets(page: Page): Promise<void> {
  await page.locator("#inspect-close").click();
  await expect(assetsDrawer(page)).toBeHidden();
}

/** 一覧に並ぶアセット 1 件 (name はコードから引く名前)。 */
export function assetRow(page: Page, name: string): Locator {
  return assetsDrawer(page).locator(`.assets-row[data-asset="${name}"]`);
}

/** 所有しているアセットの一覧まで移動する。 */
export async function openOwnedAssets(page: Page): Promise<void> {
  const owned = assetsDrawer(page).locator(".assets-owned");
  await expect(owned).toBeVisible();
  await owned.evaluate((el) => el.scrollIntoView({ block: "start" }));
}

/**
 * 持っているアセット 1 件 (sha256 で掴む)。
 *
 * 作品の一覧が名前で掴めるのに対してこちらが sha256 なのは、**blob が名前を
 * 持たない**ため (名前は各作品の `assets.json` 側にある)。
 */
export function ownedAssetRow(page: Page, sha256: string): Locator {
  return assetsDrawer(page).locator(
    `.assets-owned-row[data-sha256="${sha256}"]`
  );
}

/**
 * 設定 1 項目のコントロール。
 *
 * 群はアコーディオンで、既定では折りたたんである群がある。**折りたたまれていれば開いてから**
 * 返す — 呼ぶ側が「その項目がどの群にあり、その群が開いているか」を知っている
 * 必要は無い。
 */
export async function settingControl(
  page: Page,
  key: string
): Promise<Locator> {
  const group = page.locator(
    `#settings-panel-body .settings-group:has([data-setting-key="${key}"])`
  );
  if ((await group.getAttribute("class"))?.includes("is-collapsed") === true) {
    await group.locator(".settings-group-toggle").click();
  }
  return group.locator(`[data-setting-key="${key}"] :is(input, select)`);
}

/**
 * 正本 (Gist) のファイル一式。`LICENSE` とタイトルファイルも含む (p5stage の読み出しを
 * 通さず、偽 GitHub を直接読む)。
 */
export async function readGistFiles(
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

/** エディタで開いている作品の正本 (Gist) の ID。帯の Gist へのリンクから読む。 */
export async function openSketchGistId(page: Page): Promise<string> {
  const href = await gistLink(page).getAttribute("href");
  const id = (href ?? "").split("/").pop() ?? "";
  expect(id).not.toBe("");
  return id;
}

/**
 * その Gist に、p5stage の台帳に載っていない古い版を積む (#702)。`sketches` は古い順の
 * `sketch.js`。版の並びの最古よりさらに古い版になる (台帳ができる前の版・GitHub で直接
 * 書いた版にあたる)。シークバーが左端の先を Gist から取る道を踏める。
 */
export async function addOlderGistRevisions(
  request: APIRequestContext,
  gistId: string,
  sketches: readonly string[]
): Promise<void> {
  const response = await request.post(
    `${FAKE_GITHUB_ORIGIN}${FAKE_OLDER_REVISIONS_PATH}/${gistId}`,
    { data: { sketches } }
  );
  expect(response.status()).toBe(201);
}
