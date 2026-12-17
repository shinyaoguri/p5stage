/**
 * 全ページの上端の帯の骨格をそろえる (#759 / ADR 0117 決定 4) の回帰テスト。
 *
 * サイトのヘッダー (トップ・一覧)・作品ページの帯・エディタの帯は、載せる機能は違っても、
 * 1 段目の高さ・左端のロゴの印の位置と大きさ・右端の余白は同じにする。ページを移っても帯が同じ所に
 * 留まって見えるようにするため。ロゴの位置は印 (`.logo-mark`) の左端で測る (押せる箱の幅は
 * 画面ごとに違ってよい)。サイトのヘッダーは狭い幅でナビを 2 段目に下ろす (ADR 0155) ので、
 * 比べるのは 1 段目 (下線込み) の高さ。
 *
 * ロゴの「p5stage」の文字はサイトの面 (トップ・一覧) の広い幅だけに出し、作品ページと
 * エディタは幅にかかわらず印だけにする (#767 / ADR 0117 決定 2)。
 *
 * 部品が重ならないことは e2e/one-row-bar.spec.ts、行き来の
 * View Transition の組は e2e/bar-transition.spec.ts が見る。
 */

import { expect, test, type Page } from "@playwright/test";

import { openEditor } from "./helpers";

/** 種の公開作品 (e2e/seed.sql)。 */
const SKETCH_PATH = "/@e2e-author/E2EPublicSketch0";

/**
 * 帯を持つページ。エディタだけは実行環境との握手を待ってから測る。`site` はサイトの面
 * (ロゴに文字を添える) か。
 */
const PAGES = [
  { name: "トップ", site: true, open: (page: Page) => page.goto("/") },
  { name: "一覧", site: true, open: (page: Page) => page.goto("/explore") },
  {
    name: "作品ページ",
    site: false,
    open: (page: Page) => page.goto(SKETCH_PATH),
  },
  { name: "エディタ", site: false, open: openEditor },
] as const;

/**
 * 測る幅。1920 は一覧の上限 (`--page-max-width`) より広い幅、800 は 48rem のすぐ上、
 * 375 は狭い幅 (48rem 未満)。
 */
const VIEWPORTS = [
  { width: 1920, height: 1000, wide: true },
  { width: 1280, height: 800, wide: true },
  { width: 880, height: 800, wide: true },
  { width: 800, height: 900, wide: true },
  { width: 375, height: 812, wide: false },
] as const;

/** 帯。 */
const BAR = ":is(header.site-header, header.sketch-bar, header.editor-bar)";

interface BarMetrics {
  /** 1 段目の高さ (下線込み)。 */
  readonly barHeight: number;
  readonly markTop: number;
  /** ロゴの印の左端 (画面の左端から)。 */
  readonly markLeft: number;
  readonly markSize: number;
  /** ロゴの文字の組み方。文字が無いか隠れていれば null。 */
  readonly name: {
    readonly fontFamily: string;
    readonly fontSize: string;
    readonly fontWeight: string;
    readonly letterSpacing: string;
    /** 「p5」の色が地の文字色と違う (主色) か。 */
    readonly accentedP5: boolean;
  } | null;
  /** 帯の中で一番右に見えている押せるものの右端と、画面の右端との隙間。 */
  readonly endGap: number;
}

async function measureBar(page: Page): Promise<BarMetrics> {
  const bar = page.locator(BAR);
  await expect(bar).toHaveCount(1);
  return bar.evaluate((header) => {
    const logo = header.querySelector<HTMLAnchorElement>('a[href="/"]');
    const mark = logo?.querySelector("svg");
    if (!logo || !mark) throw new Error("帯にロゴがありません");
    const markBox = mark.getBoundingClientRect();
    const nameElement = mark.nextElementSibling as HTMLElement | null;
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    let name: BarMetrics["name"] = null;
    if (nameElement && visible(nameElement)) {
      const style = getComputedStyle(nameElement);
      const p5 = nameElement.firstElementChild;
      name = {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        accentedP5:
          p5 !== null &&
          p5.textContent?.trim() === "p5" &&
          getComputedStyle(p5).color !== style.color,
      };
    }
    // サイトのヘッダーの 2 段目 (狭い幅のナビ — ADR 0155)。1 段目との区切りは 2 段目の上端の線
    // なので、1 段目はその線の下端まで。
    const barTop = header.getBoundingClientRect().top;
    let barHeight = header.getBoundingClientRect().height;
    const nav = header.querySelector<HTMLElement>(".site-nav");
    if (nav !== null && nav.getBoundingClientRect().top > barTop + 1) {
      barHeight = nav.getBoundingClientRect().top + nav.clientTop - barTop;
    }
    // 右端の余白も 1 段目で測る (2 段目のナビは窓の端から端まで敷く)。
    const controls = [
      ...header.querySelectorAll<HTMLElement>("a, button"),
    ].filter(
      (element) =>
        visible(element) &&
        element.getBoundingClientRect().top < barTop + barHeight
    );
    const end = Math.max(
      ...controls.map((element) => element.getBoundingClientRect().right)
    );
    return {
      barHeight,
      markTop: markBox.top,
      markLeft: markBox.left,
      markSize: markBox.width,
      name,
      endGap: document.documentElement.clientWidth - end,
    };
  });
}

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.width}px`, () => {
    test.use({
      viewport: { width: viewport.width, height: viewport.height },
    });

    test("どのページでも帯の先頭行・ロゴの印・右端の余白がそろい、文字はサイトの面だけに出る", async ({
      page,
    }) => {
      const metrics: Record<string, BarMetrics> = {};
      const site = new Set<string>();
      for (const target of PAGES) {
        if (target.site) site.add(target.name);
        await target.open(page);
        // ログイン欄は JS が後から描く。描き終えてから右端を測る。
        if (target.name === "トップ" || target.name === "一覧") {
          await expect(
            page.locator("#site-account[data-ready='true']")
          ).toBeAttached();
        }
        metrics[target.name] = await measureBar(page);
      }

      const [first, ...rest] = Object.entries(metrics);
      if (first === undefined) throw new Error("測ったページがありません");
      const [firstName, base] = first;
      for (const [name, measured] of rest) {
        const label = `${name} と ${firstName}`;
        expect(measured.barHeight, label).toBe(base.barHeight);
        // 下線 1px の有無により、上下中央にそろえた印の上端は 0.5px だけずれる。
        expect(
          Math.abs(measured.markTop - base.markTop),
          label
        ).toBeLessThanOrEqual(0.5);
        expect(measured.markLeft, label).toBeCloseTo(base.markLeft, 0);
        expect(measured.markSize, label).toBe(base.markSize);
        // 狭い幅の作品ページだけは 40px 角のボタンを端に付ける (ADR 0110 決定 5)。
        if (viewport.wide || name === "エディタ") {
          expect(measured.endGap, label).toBeCloseTo(base.endGap, 0);
        }
      }

      for (const [name, measured] of Object.entries(metrics)) {
        if (site.has(name) && viewport.wide) {
          // サイトの面の広い幅では印と「p5stage」を並べ、「p5」だけ主色にする (ADR 0080 の 5)。
          // 組み方はサイトの面どうしで同じ。
          expect(measured.name?.accentedP5, name).toBe(true);
          expect(measured.name, `${name} と ${firstName}`).toEqual(base.name);
        } else {
          // 作品ページ・エディタは幅にかかわらず、サイトの面も狭い幅では印だけ。
          expect(measured.name, name).toBeNull();
        }
      }
    });
  });
}
