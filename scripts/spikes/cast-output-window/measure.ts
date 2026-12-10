/**
 * cast の試作 (#522) を、ブラウザ × 構成 × 経路の全組み合わせで自動で測る。
 *
 * 「届いた」は、出力窓の中の preview の iframe の body に印 (`data-touched-by`) を書けたこと。
 * 経路 (構成の説明は server.ts):
 *
 * 1. 映している作品から `window.open("", "output")`
 * 2. 映している作品から主の窓を経由して `parent.open("", "output")`
 * 3. 同じ cast の画面にある別の作品 (サムネイル) から `top.frames[0]` で主の窓に触り、2 と同じことをする
 * 4. 別のタブで開いた preview のページから `window.open("", "output")`
 * - 対照: cast の画面 (sandbox の外) から `window.open("", "output")` で出力窓そのものを見つけられるか。
 *   名前付きなら見つかるはず (cast から中の preview の iframe には触れないので、印ではなく窓を見る)
 *
 * あわせて、構成によらない 2 つを測る。
 *
 * 5. 作品 A が主の窓に仕込んだ `setInterval` が、作品の iframe を B に差し替えた後も動くか。
 *    仕込んだ関数が作品の realm のものか主の窓の realm のものかで分け、主の窓ごと読み込み直した後も見る
 * 6. 別のタブの preview のページから `BroadcastChannel` で、出力窓の中の preview の iframe に届くか
 *
 * 使い方: `node scripts/spikes/cast-output-window/measure.ts [chromium|chrome|webkit ...]`
 * WebKit は `npx playwright install webkit` が先に要る。`chrome` は手元の Google Chrome を使う。
 */
import {
  chromium,
  webkit,
  type Browser,
  type BrowserContext,
  type Frame,
  type Page,
} from "playwright";

import {
  castUrl,
  otherTabUrl,
  OUTPUT_NAME,
  reachSource,
  startServers,
  type Config,
} from "./server.ts";

const BROWSERS: Record<string, () => Promise<Browser>> = {
  chromium: () => chromium.launch({ channel: "chromium" }),
  chrome: () => chromium.launch({ channel: "chrome" }),
  webkit: () => webkit.launch(),
};

const CONFIGS: Config[] = [
  { named: true, sandboxed: false },
  { named: true, sandboxed: true },
  { named: false, sandboxed: false },
  { named: false, sandboxed: true },
];

const FOUND = "名前で出力窓を見つけた";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 名前で iframe を探す。読み込み直しの後は frame が入れ替わるので、毎回探す。 */
async function frameNamed(page: Page, name: string): Promise<Frame> {
  for (let i = 0; i < 50; i += 1) {
    const frame = page.frames().find((f) => f.name() === name);
    if (frame) return frame;
    await sleep(100);
  }
  throw new Error(`iframe "${name}" が見つからない`);
}

type Opened = { cast: Page; output: Page; other: Page };

async function open(context: BrowserContext, config: Config): Promise<Opened> {
  const cast = await context.newPage();
  await cast.goto(castUrl(config));
  const [output] = await Promise.all([
    cast.waitForEvent("popup"),
    cast.click("#open"),
  ]);
  await output.waitForLoadState();
  await frameNamed(output, "sampler");
  await frameNamed(cast, "sketch");
  const other = await context.newPage();
  await other.goto(otherTabUrl);
  return { cast, output, other };
}

/** 出力窓の中の preview の iframe に残った印を読み、次の経路のために消す。 */
async function takeMark(output: Page): Promise<string> {
  const sampler = await frameNamed(output, "sampler");
  return sampler.evaluate(() => {
    const mark = document.body.dataset.touchedBy ?? "";
    delete document.body.dataset.touchedBy;
    return mark;
  });
}

/** `reach` を、その文書の realm で呼ぶ。`from` はその文書から見た式。 */
const callReach = (frame: Frame | Page, from: string, label: string) =>
  frame.evaluate(
    ([source, fromExpr, labelText]) =>
      new Function(
        `${source}; return reach(${fromExpr}, ${JSON.stringify(labelText)});`
      )() as string,
    [reachSource, from, label] as const
  );

type PathRow = {
  browser: string;
  config: Config;
  path: string;
  returned: string;
  reached: boolean;
};

async function measurePaths(
  browser: string,
  context: BrowserContext,
  config: Config
) {
  const { cast, output, other } = await open(context, config);
  const sketch = await frameNamed(cast, "sketch");
  const thumb = await frameNamed(cast, "thumb");
  const paths: [string, () => Promise<string>][] = [
    // 対照は最初に回す。後の経路が "output" の名前で空の窓を作ると、名前の探索がそちらに当たるため。
    [
      "対照: cast の画面から名前で探す",
      () =>
        cast.evaluate(
          ([name, found]) => {
            const w = window.open("", name);
            if (w?.location.pathname === "/output") return found;
            // 見つからないと空の窓を "output" の名前で作ってしまうので、閉じて後の経路に残さない。
            w?.close();
            return "見つからない";
          },
          [OUTPUT_NAME, FOUND] as const
        ),
    ],
    ["1. 映している作品から", () => callReach(sketch, "window", "1")],
    ["2. 作品 → 主の窓から", () => callReach(sketch, "parent", "2")],
    [
      "3. サムネイルの作品 → 主の窓から",
      () =>
        thumb
          .evaluate(() => {
            try {
              void top!.frames[0]!.document;
            } catch (e) {
              return `主の窓に触れない: ${(e as Error).name}`;
            }
            return "主の窓に触れた";
          })
          .then(async (touched) =>
            touched === "主の窓に触れた"
              ? `主の窓に触れた / ${await callReach(thumb, "top.frames[0]", "3")}`
              : touched
          ),
    ],
    ["4. 別のタブの preview から", () => callReach(other, "window", "4")],
  ];
  // 受け側の確認: 出力窓の中の preview の iframe から、主の窓 (作品の canvas の持ち主) を読めるか
  const sampler = await frameNamed(output, "sampler");
  const receiver = await sampler.evaluate(() => {
    try {
      const main = window.parent.opener.frames[0];
      return main.document.querySelector("iframe")
        ? "読める"
        : "読めるが作品が無い";
    } catch (e) {
      return `読めない: ${(e as Error).name}`;
    }
  });
  const rows: PathRow[] = [];
  for (const [path, run] of paths) {
    const returned = await run().catch(
      (e: Error) => `失敗: ${e.message.split("\n")[0]}`
    );
    const mark = await takeMark(output);
    rows.push({
      browser,
      config,
      path,
      returned,
      reached: mark !== "" || returned === FOUND,
    });
  }
  return { rows, receiver };
}

type ExtraRow = { browser: string; check: string; result: string };

async function measurePersistence(
  browser: string,
  context: BrowserContext
): Promise<ExtraRow[]> {
  const { cast } = await open(context, { named: true, sandboxed: false });
  const sketch = await frameNamed(cast, "sketch");
  await sketch.evaluate(() => {
    const main = parent as Window & { __fromSketchRealm?: number };
    // 作品の realm の関数を、主の窓のタイマーに登録する
    main.setInterval(() => {
      main.__fromSketchRealm = (main.__fromSketchRealm ?? 0) + 1;
    }, 20);
    // 主の窓の realm で関数を作って登録する (作品が消えても主の窓のものとして残る)
    new (main as unknown as { Function: FunctionConstructor }).Function(
      "setInterval(() => { window.__fromMainRealm = (window.__fromMainRealm ?? 0) + 1; }, 20);"
    )();
  });
  const counts = (frame: Frame) =>
    frame.evaluate(() => {
      const w = window as Window & {
        __fromSketchRealm?: number;
        __fromMainRealm?: number;
      };
      return {
        sketchRealm: w.__fromSketchRealm ?? 0,
        mainRealm: w.__fromMainRealm ?? 0,
      };
    });

  const main = await frameNamed(cast, "main");
  await main.evaluate(() =>
    (window as unknown as { replaceSketch(): void }).replaceSketch()
  );
  await sleep(200);
  const before = await counts(main);
  await sleep(500);
  const after = await counts(main);

  await cast.click("#reload");
  await sleep(1000);
  const reloaded = await counts(await frameNamed(cast, "main"));

  const moving = (a: number, b: number) => (b > a ? "動き続ける" : "止まる");
  return [
    {
      browser,
      check: "5. 作品を差し替えた後、作品の realm の関数で仕込んだタイマー",
      result: moving(before.sketchRealm, after.sketchRealm),
    },
    {
      browser,
      check: "5. 作品を差し替えた後、主の窓の realm の関数で仕込んだタイマー",
      result: moving(before.mainRealm, after.mainRealm),
    },
    {
      browser,
      check: "5. 主の窓ごと読み込み直した後の、仕込んだタイマー",
      result:
        reloaded.sketchRealm + reloaded.mainRealm === 0 ? "消える" : "残る",
    },
  ];
}

async function measureBroadcast(
  browser: string,
  context: BrowserContext
): Promise<ExtraRow> {
  const { output, other } = await open(context, {
    named: false,
    sandboxed: true,
  });
  await other.evaluate(() =>
    new BroadcastChannel("cast").postMessage("別のタブから")
  );
  await sleep(500);
  const sampler = await frameNamed(output, "sampler");
  const got = await sampler.evaluate(
    () => document.body.dataset.broadcast ?? ""
  );
  return {
    browser,
    check: "6. 別のタブの preview から BroadcastChannel",
    result: got ? `届く (${got})` : "届かない",
  };
}

const names = process.argv.slice(2);
const targets = names.length > 0 ? names : Object.keys(BROWSERS);
const close = await startServers();
const pathRows: PathRow[] = [];
const extraRows: ExtraRow[] = [];
try {
  for (const name of targets) {
    const launch = BROWSERS[name];
    if (!launch) throw new Error(`知らないブラウザ: ${name}`);
    const browser = await launch();
    const fresh = async <T>(run: (context: BrowserContext) => Promise<T>) => {
      const context = await browser.newContext();
      try {
        return await run(context);
      } finally {
        await context.close();
      }
    };
    try {
      for (const config of CONFIGS) {
        const { rows, receiver } = await fresh((c) =>
          measurePaths(name, c, config)
        );
        pathRows.push(...rows);
        if (config.named) {
          extraRows.push({
            browser: name,
            check: `受け側: 出力窓の中の preview から主の窓を読めるか (主の窓の sandbox ${config.sandboxed ? "あり" : "なし"})`,
            result: receiver,
          });
        }
      }
      extraRows.push(...(await fresh((c) => measurePersistence(name, c))));
      extraRows.push(await fresh((c) => measureBroadcast(name, c)));
    } finally {
      await browser.close();
    }
  }
} finally {
  await close();
}

console.log(`\n対象: ${targets.join(", ")}\n`);
console.log(
  "| ブラウザ | 出力窓 | 主の窓の sandbox | 経路 | 届いた | 返り値 |"
);
console.log("| --- | --- | --- | --- | --- | --- |");
for (const r of pathRows) {
  console.log(
    `| ${r.browser} | ${r.config.named ? "名前付き" : "名前無し"} | ${r.config.sandboxed ? "あり" : "なし"} | ${r.path} | ${r.reached ? "**届いた**" : "届かない"} | ${r.returned} |`
  );
}
console.log("\n| ブラウザ | 確かめたこと | 結果 |");
console.log("| --- | --- | --- |");
for (const r of extraRows)
  console.log(`| ${r.browser} | ${r.check} | ${r.result} |`);
