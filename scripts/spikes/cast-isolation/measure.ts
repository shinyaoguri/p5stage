/**
 * cast の試作 (#520) を、ブラウザ × 構成の全組み合わせで自動で測る。
 *
 * 測ること (構成の説明は server.ts):
 *
 * 1. 作品が 2 秒止まる間に、cast の画面の心拍が最大で何 ms 空くか (止まらなければ数十 ms)
 * 2. 作品が `while (true) {}` に入った後も、cast の画面が応えるか (ブラックアウトを押せるか)
 * 3. その後、作品の iframe を捨てて読み込み直すと、新しい作品が動くか (次の作品へ切り替えられるか)。
 *    同じオリジンで読み込み直す場合と、別のオリジンで読み込み直す場合の 2 通り
 *
 * 使い方: `node scripts/spikes/cast-isolation/measure.ts [chromium|chrome|webkit|firefox ...]`
 * WebKit と Firefox は `npx playwright install webkit firefox` が先に要る。`chrome` は
 * 手元に入っている Google Chrome を使う。WebKit は Safari そのものではないので、Safari は
 * server.ts を立てて手で確かめる。
 */
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";

import { castUrl, startServers, VARIANTS, type Variant } from "./server.ts";

const BROWSERS: Record<string, () => Promise<Browser>> = {
  // 既定の headless shell はサイト単位のプロセス分離をしないので、利用者の Chrome と同じ
  // 新しい headless (`channel: "chromium"`) で立てる。
  chromium: () => chromium.launch({ channel: "chromium" }),
  chrome: () => chromium.launch({ channel: "chrome" }),
  webkit: () => webkit.launch(),
  // Playwright の Firefox は既定でサイト単位のプロセス分離 (Fission) が切れていることがあるので、
  // 利用者の Firefox と同じく入れる。
  firefox: () =>
    firefox.launch({ firefoxUserPrefs: { "fission.autostart": true } }),
};

const TIMEOUT = "timeout" as const;

/** 読み込み直した作品が動き出すまで待つ長さ。固まったプロセスがいずれ片付くかを見るなら延ばす。 */
const REPLACE_TIMEOUT_MS = Number(process.env.REPLACE_TIMEOUT_MS ?? 8000);

/** cast の画面が固まっていれば evaluate が返らないので、期限を付けて待つ。 */
function within<T>(
  ms: number,
  run: () => Promise<T>
): Promise<T | typeof TIMEOUT> {
  return Promise.race([
    run(),
    new Promise<typeof TIMEOUT>((resolve) =>
      setTimeout(() => resolve(TIMEOUT), ms)
    ),
  ]);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Row = {
  browser: string;
  variant: Variant;
  originAgentCluster: unknown;
  busyGapMs: number | typeof TIMEOUT;
  responsiveDuringHang: boolean;
  replacedAfterHang: boolean | "skipped";
  freshAfterHang: boolean | "skipped";
};

declare global {
  interface Window {
    spike: {
      ready: Promise<{ originAgentCluster: unknown }>;
      reset(): void;
      maxGap(): number;
      send(type: "busy" | "hang", ms?: number): void;
      blackout(): boolean;
      replace(): Promise<{ originAgentCluster: unknown }>;
      replaceFresh(): Promise<{ originAgentCluster: unknown }>;
    };
  }
}

async function measure(
  page: Page,
  browser: string,
  variant: Variant
): Promise<Row> {
  await page.goto(castUrl(variant));
  const ready = await page.evaluate(() => window.spike.ready);

  // 1. 作品が 2 秒止まる間の、cast の心拍の最大の間隔
  await page.evaluate(() => {
    window.spike.reset();
    window.spike.send("busy", 2000);
  });
  await sleep(2600);
  const busyGapMs = await within(5000, () =>
    page.evaluate(() => window.spike.maxGap())
  );

  // 2. 無限ループの後も cast が応えるか (ブラックアウトの覆いを出せるか)
  await page.evaluate(() => window.spike.send("hang"));
  await sleep(1000);
  const blackout = await within(3000, () =>
    page.evaluate(() => window.spike.blackout())
  );
  const responsiveDuringHang = blackout === true;

  // 3. 作品を捨てて読み込み直せるか。cast が固まっていれば試せない
  const replaced = responsiveDuringHang
    ? await within(REPLACE_TIMEOUT_MS, () =>
        page.evaluate(() => window.spike.replace())
      )
    : TIMEOUT;

  // 4. 別のオリジンで読み込み直せるか
  const fresh = responsiveDuringHang
    ? await within(REPLACE_TIMEOUT_MS, () =>
        page.evaluate(() => window.spike.replaceFresh())
      )
    : TIMEOUT;

  return {
    browser,
    variant,
    originAgentCluster: ready.originAgentCluster,
    busyGapMs,
    responsiveDuringHang,
    replacedAfterHang: responsiveDuringHang ? replaced !== TIMEOUT : "skipped",
    freshAfterHang: responsiveDuringHang ? fresh !== TIMEOUT : "skipped",
  };
}

const names = process.argv.slice(2);
const targets = names.length > 0 ? names : Object.keys(BROWSERS);
const close = await startServers();
const rows: Row[] = [];
try {
  for (const name of targets) {
    const launch = BROWSERS[name];
    if (!launch) throw new Error(`知らないブラウザ: ${name}`);
    for (const variant of Object.keys(VARIANTS) as Variant[]) {
      // 固まったレンダラを次の構成へ持ち越さないよう、構成ごとにブラウザを立て直す。
      const browser = await launch();
      try {
        const page = await browser.newPage();
        rows.push(await measure(page, name, variant));
      } finally {
        await within(10_000, () => browser.close());
      }
    }
  }
} finally {
  await close();
}

const versions = targets.join(", ");
console.log(`\n対象: ${versions}\n`);
console.log(
  "| ブラウザ | 構成 | 作品の originAgentCluster | 作品が 2 秒止まる間の cast の最大間隔 | 無限ループ中に cast が応える | 同じオリジンで読み込み直して動く | 別のオリジンで読み込み直して動く |"
);
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const r of rows) {
  const gap = r.busyGapMs === TIMEOUT ? "応答なし" : `${r.busyGapMs} ms`;
  const yesNo = (v: boolean | "skipped") =>
    v === "skipped" ? "—" : v ? "はい" : "いいえ";
  console.log(
    `| ${r.browser} | ${r.variant} | ${String(r.originAgentCluster)} | ${gap} | ${r.responsiveDuringHang ? "はい" : "いいえ"} | ${yesNo(r.replacedAfterHang)} | ${yesNo(r.freshAfterHang)} |`
  );
}
