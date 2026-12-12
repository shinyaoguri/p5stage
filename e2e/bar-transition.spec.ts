/**
 * 作品ページとエディタの行き来 (ADR 0099 決定 7)。
 *
 * 両画面の帯の槽 (ロゴ・名札・表示モード・情報・全画面・右端のメニュー) と実行面・
 * コードに同じ `view-transition-name` を付け、移るときに作品と帯が留まって見えるように
 * する。名前は 1 ページに 1 つ (ADR 0095)。動きそのものは e2e ジョブの録画 (アニメーション
 * WebP) で確かめる。
 */

import { expect, test, type Page } from "@playwright/test";

import { login, openEditor, saveNewSketch } from "./helpers";

/** 両画面に必ずある組の名前。 */
const SHARED = [
  // 帯とロゴの組は、サイトのヘッダーとも同じ名前 (ADR 0117 決定 4)。
  "bar",
  "bar-logo",
  "sketch-bar-name",
  "sketch-bar-view",
  "sketch-bar-info",
  "sketch-bar-share",
  "sketch-bar-fullscreen",
  "sketch-bar-menu",
  "sketch-stage",
  "sketch-code",
] as const;

/**
 * エディタにだけある組の名前。作品ページへの出口 (保存済みのみ) はロゴの右に並び、作品ページ側に
 * 相手が無い (ADR 0117)。
 */
const EDITOR_ONLY = ["sketch-bar-exit"] as const;

/** 帯の槽の組の名前 (実行面・コードを除く)。 */
const BAR_SLOTS = SHARED.filter(
  (name) =>
    name === "bar" || name.startsWith("bar-") || name.startsWith("sketch-bar")
);

/** 遷移が組まれた時点の、帯の槽の元の写しと新しい写しの見え方。 */
interface SlotSnapshot {
  readonly name: string;
  readonly group: { readonly width: number; readonly height: number };
  /** 元の写し。描かれないなら null。 */
  readonly old: { readonly width: number; readonly height: number } | null;
  readonly newOpacity: string;
}

/** 遷移が組まれた時点で動いている擬似要素の、長さ・緩急・fill。 */
interface PseudoTiming {
  readonly duration: number;
  readonly easing: string;
  readonly fill: string;
}

declare global {
  interface Window {
    __barTransition?: { transition: boolean; slots: SlotSnapshot[] };
    __pseudoTimings?: Record<string, PseudoTiming>;
  }
}

/**
 * 遷移先の `pagereveal` で、帯の槽ごとに組・元の写し・新しい写しの寸法と不透明度を記録する。
 * 写しの寸法は擬似要素の計算値でしか読めない (箱の位置は DOM に出ない)。
 */
async function recordBarTransition(page: Page): Promise<void> {
  await page.addInitScript((slots: readonly string[]) => {
    window.addEventListener("pagereveal", (event) => {
      const transition = (
        event as Event & { viewTransition?: ViewTransition | null }
      ).viewTransition;
      if (transition == null) {
        window.__barTransition = { transition: false, slots: [] };
        return;
      }
      void transition.ready.then(() => {
        const style = (pseudo: string) =>
          getComputedStyle(document.documentElement, pseudo);
        window.__barTransition = {
          transition: true,
          slots: slots
            .map((name) => {
              const group = style(`::view-transition-group(${name})`);
              const old = style(`::view-transition-old(${name})`);
              return {
                name,
                group: {
                  width: parseFloat(group.width),
                  height: parseFloat(group.height),
                },
                old:
                  old.display === "none" || old.opacity === "0"
                    ? null
                    : {
                        width: parseFloat(old.width),
                        height: parseFloat(old.height),
                      },
                newOpacity: style(`::view-transition-new(${name})`).opacity,
              };
            })
            // 幅で隠れる槽 (狭い幅の全画面は「表示」の中 — ADR 0110 決定 5) は組を作らない。
            .filter((slot) => Number.isFinite(slot.group.width)),
        };
      });
    });
  }, BAR_SLOTS);
}

/**
 * 遷移先の `pagereveal` で、動いている `::view-transition-*` を擬似要素の名前ごとに記録する
 * (#693)。長さは `getComputedTiming()` の値 (組から受け継いだ後の実際の長さ)。
 */
async function recordPseudoTimings(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.addEventListener("pagereveal", (event) => {
      const transition = (
        event as Event & { viewTransition?: ViewTransition | null }
      ).viewTransition;
      if (transition == null) {
        window.__pseudoTimings = {};
        return;
      }
      void transition.ready.then(() => {
        const timings: Record<string, PseudoTiming> = {};
        for (const animation of document.getAnimations()) {
          const effect = animation.effect as KeyframeEffect | null;
          const pseudo = effect?.pseudoElement ?? "";
          if (effect === null || !pseudo.startsWith("::view-transition")) {
            continue;
          }
          const timing = effect.getComputedTiming();
          timings[pseudo] = {
            duration: Number(timing.duration),
            // CSS の animation-timing-function は効果ではなくキーフレームに付くので
            // (getComputedTiming().easing はいつも linear)、擬似要素の計算値で見る。
            easing: getComputedStyle(document.documentElement, pseudo)
              .animationTimingFunction,
            fill: String(timing.fill),
          };
        }
        window.__pseudoTimings = timings;
      });
    });
  });
}

async function pseudoTimings(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.__pseudoTimings))
    .not.toBeUndefined();
  const recorded = await page.evaluate(() => window.__pseudoTimings);
  if (recorded === undefined)
    throw new Error("pagereveal が記録されていません");
  await page.evaluate(() => {
    delete window.__pseudoTimings;
  });
  return recorded;
}

async function barTransition(page: Page) {
  await expect
    .poll(() => page.evaluate(() => window.__barTransition))
    .not.toBeUndefined();
  const recorded = await page.evaluate(() => window.__barTransition);
  if (recorded === undefined)
    throw new Error("pagereveal が記録されていません");
  return recorded;
}

/** 描かれている要素の `view-transition-name` を数える (none は除く)。 */
async function transitionNames(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const counts: Record<string, number> = {};
    for (const element of document.querySelectorAll("*")) {
      // 描かれていない要素は写されない (出し入れする出口の片方など)。
      if (element.getClientRects().length === 0) continue;
      const name = getComputedStyle(element).viewTransitionName;
      if (name === "" || name === "none") continue;
      counts[name] = (counts[name] ?? 0) + 1;
    }
    return counts;
  });
}

/** 帯の右の群のボタンの位置 (左端と幅)。 */
async function rightSlots(page: Page) {
  const slots: Record<string, { x: number; width: number } | null> = {};
  for (const selector of [
    "#sketch-info-toggle",
    "#share-toggle",
    "#fullscreen",
    "#account-menu-toggle",
  ]) {
    const box = await page.locator(selector).boundingBox();
    slots[selector] = box === null ? null : { x: box.x, width: box.width };
  }
  return slots;
}

test.describe("作品ページとエディタの行き来", () => {
  test("両画面の帯の槽と実行面・コードは同じ名前を 1 つずつ持ち、右の群は同じ位置にある", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E 行き来", "public");
    // 表示モードの部品 (広い幅は 2 つのボタン、狭い幅は「表示」— ADR 0110 決定 5) は JS が
    // 組み立てる。揃うまで待つ。
    await expect(page.locator(".editor-bar #view-menu-toggle")).toBeAttached();

    const editorNames = await transitionNames(page);
    for (const name of [...SHARED, ...EDITOR_ONLY]) {
      expect(editorNames[name]).toBe(1);
    }
    for (const [name, count] of Object.entries(editorNames)) {
      expect(count, `${name} が 1 ページに複数ある`).toBe(1);
    }
    const editorSlots = await rightSlots(page);

    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    await expect(page.locator(".sketch-bar #view-menu-toggle")).toBeAttached();
    await expect(
      page.locator(".account-panel[data-ready='true']")
    ).toBeAttached();

    const pageNames = await transitionNames(page);
    // 作品ページはコードを隠して開く (表示モードの既定)。コードの組だけは無くてよい。
    for (const name of SHARED.filter((name) => name !== "sketch-code")) {
      expect(pageNames[name]).toBe(1);
    }
    for (const name of EDITOR_ONLY) expect(pageNames[name]).toBeUndefined();
    for (const [name, count] of Object.entries(pageNames)) {
      expect(count, `${name} が 1 ページに複数ある`).toBe(1);
    }

    // 右の群 (情報・共有・全画面・メニュー) は右端から同じ位置に並ぶ (ADR 0110 決定 1)。
    expect(await rightSlots(page)).toEqual(editorSlots);

    // 狭い画面 (ボタンを 40px 角にし、表示モードを「表示」にまとめる境の下) でも同じ。
    await page.setViewportSize({ width: 375, height: 812 });
    const pageNarrow = await rightSlots(page);
    await page.locator("#sketch-edit-link").click();
    // 表示モードの部品 (広い幅は 2 つのボタン、狭い幅は「表示」— ADR 0110 決定 5) が揃うまで待つ。
    await expect(page.locator(".editor-bar #view-menu-toggle")).toBeAttached();
    expect(await rightSlots(page)).toEqual(pageNarrow);
  });

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`${viewport.width}×${viewport.height}: 移る間、帯の槽の元の写しは伸びて帯の外へ重ならず、新しい写しはすぐ出る (#688)`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await recordBarTransition(page);
      await openEditor(page);
      await login(page);
      await saveNewSketch(page, "E2E 名札の入れ替わり", "public");
      // 表示モードの部品 (広い幅は 2 つのボタン、狭い幅は「表示」— ADR 0110 決定 5) が揃うまで待つ。
      await expect(
        page.locator(".editor-bar #view-menu-toggle")
      ).toBeAttached();

      // エディタ → 作品ページ。名札の中身 (実行・名前・「ファイル」 ↔ 題・作者) と幅が違う。
      await page.locator("#sketch-page-exit").click();
      await expect(page.locator(".sketch-page")).toBeVisible();
      const toPage = await barTransition(page);
      expect(toPage.transition).toBe(true);
      for (const slot of toPage.slots) {
        // 元の写しを描くなら、組 (= 新しい槽の箱) を越えて伸びてはならない。
        if (slot.old !== null) {
          expect(
            slot.old.width,
            `${slot.name} の元の写しの幅`
          ).toBeLessThanOrEqual(slot.group.width + 0.5);
          expect(
            slot.old.height,
            `${slot.name} の元の写しの高さ`
          ).toBeLessThanOrEqual(slot.group.height + 0.5);
        }
        // 留める槽は移った瞬間から出ている (フェードで出すと同じ絵のアイコンが点滅する)。
        expect(slot.newOpacity, `${slot.name} の新しい写し`).toBe("1");
      }

      // 作品ページ → エディタも同じ。
      await page.evaluate(() => {
        delete window.__barTransition;
      });
      await page.locator("#sketch-edit-link").click();
      // 表示モードの部品 (広い幅は 2 つのボタン、狭い幅は「表示」— ADR 0110 決定 5) が揃うまで待つ。
      await expect(
        page.locator(".editor-bar #view-menu-toggle")
      ).toBeAttached();
      const toEditor = await barTransition(page);
      expect(toEditor.transition).toBe(true);
      for (const slot of toEditor.slots) {
        if (slot.old !== null) {
          expect(
            slot.old.width,
            `${slot.name} の元の写しの幅`
          ).toBeLessThanOrEqual(slot.group.width + 0.5);
          expect(
            slot.old.height,
            `${slot.name} の元の写しの高さ`
          ).toBeLessThanOrEqual(slot.group.height + 0.5);
        }
        expect(slot.newOpacity, `${slot.name} の新しい写し`).toBe("1");
      }
    });
  }

  test("コードの欄は本文と同じ長さの等速で出入りし、組と実行面は動かない (#693)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await recordPseudoTimings(page);
    await openEditor(page);
    await login(page);
    await saveNewSketch(page, "E2E コードの欄の出入り", "public");
    await expect(page.locator(".editor-bar #view-menu-toggle")).toBeAttached();

    const expectSteadyFade = (
      timings: Record<string, PseudoTiming>,
      pseudo: string
    ) => {
      const root = timings["::view-transition-old(root)"];
      const code = timings[pseudo];
      expect(root, "本文のクロスフェード").toBeDefined();
      expect(code, pseudo).toBeDefined();
      expect(root?.duration).toBeGreaterThan(0);
      // 本文と同じ長さ (`--dur-fade`) で、等速で、終わるまで透けた状態を保つ。
      expect(code).toEqual({
        duration: root?.duration,
        easing: "linear",
        fill: "both",
      });
      // 組の位置と大きさは補間しない。実行面は写しも組も動かさない (作品が留まって見える)。
      for (const still of [
        "::view-transition-group(sketch-code)",
        "::view-transition-group(sketch-stage)",
        "::view-transition-old(sketch-stage)",
        "::view-transition-new(sketch-stage)",
      ]) {
        expect(timings[still], still).toBeUndefined();
      }
    };

    // エディタ → 作品ページ (コードを隠す既定)。コードの欄は元の写しだけで、等速で消える。
    await page.locator("#sketch-page-exit").click();
    await expect(page.locator(".sketch-page")).toBeVisible();
    const toPage = await pseudoTimings(page);
    expectSteadyFade(toPage, "::view-transition-old(sketch-code)");
    expect(toPage["::view-transition-new(sketch-code)"]).toBeUndefined();

    // 作品ページ → エディタ。コードの欄は新しい写しだけで、等速で出る。
    await page.locator("#sketch-edit-link").click();
    await expect(page.locator(".editor-bar #view-menu-toggle")).toBeAttached();
    const toEditor = await pseudoTimings(page);
    expectSteadyFade(toEditor, "::view-transition-new(sketch-code)");
    expect(toEditor["::view-transition-old(sketch-code)"]).toBeUndefined();
  });

  test.describe("動きを減らす設定", () => {
    test.use({ reducedMotion: "reduce" });

    test("エディタから作品ページへは遷移の動きを付けずに移る", async ({
      page,
    }) => {
      await recordBarTransition(page);
      await openEditor(page);
      await login(page);
      await saveNewSketch(page, "E2E 動きを減らす", "public");
      await page.locator("#sketch-page-exit").click();
      await expect(page.locator(".sketch-page")).toBeVisible();
      expect(await barTransition(page)).toEqual({
        transition: false,
        slots: [],
      });
    });
  });
});
