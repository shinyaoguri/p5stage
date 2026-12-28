import { test as base } from "@playwright/test";

import { PREVIEW_PORT } from "../origins";

/** 作品を止めるまでのコマ数。撮る前の待ち (`settle` の 600ms) で必ず届く数にする。 */
const STILL_FRAME = 24;

/**
 * 撮るたびに変わるものを固定する (ページと iframe の、どのスクリプトよりも先に走る)。
 *
 * 1 バイトも違わない画像は Gyazo へ上げ直さない (`scripts/share-shots.ts` — #1418) ので、画面が
 * 変わっていないのに時刻や乱数だけが違う画像を減らすほど、枠が新しい画像に回る (#1544)。
 */
function hold({
  still,
  frames,
  sketchPort,
}: {
  still: boolean;
  frames: number;
  sketchPort: string;
}): void {
  // 乱数。仮の作品名と、作品の `random()` がここから引く。
  let state = 1;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // 作品は別オリジンのランナーの中の、さらに srcdoc の iframe で動く。
  if (location.port === sketchPort || location.href === "about:srcdoc") {
    // 作品は決まったコマで止める。動きを録る場面では止めない。Cast も止めない。作品の canvas を
    // 映像として受け取るので、描き直されないと会場と出力に何も映らない。
    const cast = [location.origin, ...location.ancestorOrigins].some((origin) =>
      /^http:\/\/(c-|cast\.)/.test(origin)
    );
    if (!still || cast) return;
    // 数えるのは p5.js のコマ (`frameCount`)。ブラウザのコマで数えると、読み込みが遅いときに
    // 何も描かないまま止まる。p5.js は前のコマからの時間で描くかを決めるので、時計もコマで進める。
    const request = window.requestAnimationFrame.bind(window);
    const now = performance.now.bind(performance);
    let clock = 0;
    let drawing = false;
    let last = frames;
    let waiting: FrameRequestCallback | null = null;
    const drawn = (): number => {
      const { frameCount } = window as { frameCount?: unknown };
      return typeof frameCount === "number" ? frameCount : 0;
    };
    performance.now = () => (drawing ? clock : now());
    window.requestAnimationFrame = (callback) =>
      request(() => {
        if (drawn() >= last) {
          waiting = callback;
          return;
        }
        // 描き始めるまでは実際の時計に合わせる (p5.js が起動の時刻を実際の時計で控える)。
        clock = drawn() === 0 ? now() : clock + 1000 / 60;
        drawing = true;
        try {
          callback(clock);
        } finally {
          drawing = false;
        }
      });
    // 大きさが変わると canvas は消えるので、止めた後でも描き直させる。
    window.addEventListener("resize", () => {
      last = Math.max(last, drawn() + 2);
      if (waiting !== null) window.requestAnimationFrame(waiting);
      waiting = null;
    });
    return;
  }

  // 画面に出る時刻。種も操作の記録も「今」から作るので、撮った時刻がそのまま写る。
  // 場面が決めた日時 (上演の日など) は「今」から離れているので、書き換えずに写す。
  const DAY = 24 * 60 * 60 * 1000;
  const recent = (year: string | undefined, monthDay: string): boolean => {
    const now = Date.now();
    const thisYear = new Date(now).getFullYear();
    // 年の無い表記は、いちばん近い年のものとして読む (年末年始に撮ることもある)。
    const years =
      year === undefined ? [thisYear - 1, thisYear, thisYear + 1] : [year];
    return years.some(
      (each) => Math.abs(Date.parse(`${each}/${monthDay}`) - now) < 30 * DAY
    );
  };
  const steady = (text: string): string =>
    text
      .replace(
        /(?<![\d/])(?:(\d{4})\/)?(\d{1,2}\/\d{1,2})( \d{2}:\d{2})?(?![\d/:])/g,
        (found, year?: string, monthDay = "", time?: string) =>
          (year ?? time) !== undefined && recent(year, monthDay)
            ? `${year === undefined ? "" : "2026/"}12/10${time === undefined ? "" : " 12:00"}`
            : found
      )
      .replace(
        /\b([A-Z][a-z]{2} \d{1,2})(?:, (\d{4}))?, \d{2}:\d{2}/g,
        (found, monthDay: string, year?: string) =>
          recent(year, monthDay)
            ? `Dec 10${year === undefined ? "" : ", 2026"}, 12:00`
            : found
      );
  const visit = (root: Node): void => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (
      let node: Node | null =
        root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
      node;
      node = walker.nextNode()
    ) {
      const text = node.nodeValue ?? "";
      const next = steady(text);
      if (next !== text) node.nodeValue = next;
    }
  };
  new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      if (type === "characterData") visit(target);
      else addedNodes.forEach(visit);
    }
  }).observe(document, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}

/** 証跡の場面が使う `test`。どのコンテキストにも `hold` を入れる。 */
export const test = base.extend<object, { steady: undefined }>({
  steady: [
    async ({ browser }, use) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await newContext(options);
        await context.addInitScript(hold, {
          still: options?.recordVideo === undefined,
          frames: STILL_FRAME,
          sketchPort: String(PREVIEW_PORT),
        });
        return context;
      };
      await use(undefined);
      browser.newContext = newContext;
    },
    { scope: "worker", auto: true },
  ],
});
