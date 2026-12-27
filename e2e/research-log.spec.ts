/**
 * 研究用の操作の記録を、本体の API から研究用の Worker まで通す (#1341 / ADR 0815)。
 *
 * 約束ごとは単体テスト (`apps/web/test/research-api.test.ts`) が見る。ここで見るのは、別々に動く
 * 2 つの Worker が service binding でつながり、本人が止める・取り出す・消せることと、作品ページが
 * 見えている間と操作を残すこと (#1342)、ポリシーの節の操作が効くこと (#1343)。
 */

import { expect, test } from "@playwright/test";

import { hasSketchCanvas, loginAsFreshViewer } from "./helpers";
import { STATS_ORIGIN, WEB_ORIGIN } from "./origins";

const EVENT = {
  tab: "00000000000000aa",
  page: "00000000000000bb",
  seq: 0,
  at: 100,
  kind: "code",
  values: { to: "open" },
};
const headers = { Origin: WEB_ORIGIN };

test("ログイン中の人の操作を残し、本人が取り出し、止め、消せる", async ({
  page,
}) => {
  const api = page.request;
  const mode = async () =>
    ((await (await api.get("/api/research/mode")).json()) as { mode: string })
      .mode;
  const log = async (): Promise<unknown> =>
    (await api.get("/api/research/log")).json();

  expect(await mode()).toBe("counts");
  await page.goto("/edit");
  await loginAsFreshViewer(page);
  expect(await mode()).toBe("log");

  const started = await api.post("/api/research/visits", { headers });
  const { visit } = (await started.json()) as { visit: string };
  const send = async (seq: number) =>
    (
      await api.post(`/api/research/visits/${visit}/events`, {
        headers,
        data: [{ ...EVENT, seq }],
      })
    ).json();
  expect(await send(0)).toEqual({ open: true });
  expect(await log()).toMatchObject([{ kind: "code", detail: { to: "open" } }]);

  await api.put("/api/research/recording", {
    headers,
    data: { recording: false },
  });
  expect(await mode()).toBe("off");
  expect(await send(1)).toEqual({ open: false });

  const erased = await api.delete("/api/research/log", { headers });
  expect(erased.status()).toBe(204);
  expect(await log()).toEqual([]);
});

interface Row {
  readonly visit_id: string;
  readonly tab_id: string;
  readonly page_id: string;
  readonly seq: number;
  readonly kind: string;
  readonly detail: Record<string, string>;
}

test("ログイン中に作品を見ると、見えていた対象と操作だけが 1 つの訪問に残る", async ({
  page,
}) => {
  const log = async (): Promise<Row[]> =>
    (await page.request.get("/api/research/log")).json();
  const counted: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${STATS_ORIGIN}/`)) counted.push("count");
  });
  /** 作品が動き、記録が始まるまで待つ。訪問の始まりは、溜まった分を送る前に決まる。 */
  const open = async (path: string) => {
    await page.goto(path);
    await expect.poll(() => hasSketchCanvas(page)).toBe(true);
    await expect(page.locator("#sketch-fork-button")).toBeVisible();
  };

  await page.goto("/edit");
  await loginAsFreshViewer(page);

  await open("/@e2e-author/E2EPublicSketch0");
  await page.locator("#view-code").click();
  await page.locator("#view-code").click();
  await page.locator("#sketch-fork-button").click();
  // 離れるときに残りを送る。別の作品へ移っても同じ訪問が続く。
  await open("/@e2e-author/E2EPublicSketch0?view=split");
  await page.goto("/");

  const steps = (rows: readonly Row[]) =>
    rows
      .toSorted((a, b) => a.seq - b.seq)
      .map(({ kind, detail }) =>
        [kind, detail.target ?? detail.to ?? detail.entry].join(" ").trim()
      );
  await expect
    .poll(async () => new Set((await log()).map((row) => row.page_id)).size)
    .toBe(2);
  const rows = await log();
  expect(new Set(rows.map((row) => row.visit_id)).size).toBe(1);
  expect(new Set(rows.map((row) => row.tab_id)).size).toBe(1);

  const pages = Map.groupBy(rows, (row) => row.page_id);
  const [plain, linked] = [...pages.values()]
    .map(steps)
    .sort((a, b) => b[0]!.localeCompare(a[0]!));
  expect(plain).toEqual([
    "open plain",
    "shown work",
    "code open",
    "shown code",
    "code closed",
    "hidden code",
    "remix",
    "hidden work",
  ]);
  // 最初から出ているコードは、見えた対象であって操作ではない。
  expect(linked?.[0]).toBe("open linked");
  expect(linked).toContain("shown code");
  expect(linked).not.toContain("code open");
  expect(rows.find((row) => row.kind === "open")?.detail).toMatchObject({
    relation: "other",
    origin: "original",
  });

  // 件数の側には送らない。
  expect(counted).toEqual([]);
});

test("ポリシーの節のスイッチで、本人が止め、取り出し、全部消せる", async ({
  page,
}) => {
  const api = page.request;
  const box = page.locator("#research-stats-control");
  const toggle = box.getByRole("switch", { name: "利用状況の記録を許可する" });
  const download = box.getByRole("link", { name: "記録をダウンロード" });
  const erase = box.getByRole("button", { name: "記録をすべて消す" });
  const recording = async () =>
    (
      (await (await api.get("/api/research/recording")).json()) as {
        recording: boolean;
      }
    ).recording;

  await page.goto("/privacy#research-stats");
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  await expect(download).toBeHidden();
  await expect(erase).toBeHidden();
  // ログインする前にこのブラウザで止めておく。
  await toggle.uncheck();

  await page.goto("/edit");
  await loginAsFreshViewer(page);
  await api.post("/api/research/visits", { headers });
  await page.goto("/privacy#research-stats");
  // ほかの端末では記録するので、止まっているのはこのブラウザだけだと言う。
  await expect(box.getByText("このブラウザだけで止めています。")).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(box.getByText("このブラウザだけで")).toBeHidden();
  await expect(toggle).toBeEnabled();
  expect(await recording()).toBe(true);

  await toggle.uncheck();
  await expect(toggle).toBeEnabled();
  expect(await recording()).toBe(false);
  await page.reload();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();

  const [file] = await Promise.all([
    page.waitForEvent("download"),
    download.click(),
  ]);
  expect(file.suggestedFilename()).toBe("p5stage-research-log.json");
  expect(await file.failure()).toBeNull();
  expect(await (await api.get("/api/research/log")).json()).toHaveLength(1);

  await erase.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "やめる" }).click();
  expect(await (await api.get("/api/research/log")).json()).toHaveLength(1);
  await erase.click();
  await dialog.getByRole("button", { name: "記録をすべて消す" }).click();
  await expect(box.getByText("記録をすべて消しました。")).toBeVisible();
  expect(await (await api.get("/api/research/log")).json()).toEqual([]);

  // 消しても、止める設定は変わらない。
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeEnabled();
  expect(await recording()).toBe(true);

  // 保存に失敗したら、止めたことにしない。
  await page.route("**/api/research/recording", (route) =>
    route.fulfill({ status: 503, body: "{}" })
  );
  await toggle.click();
  await expect(box.getByText("うまくいきませんでした")).toBeVisible();
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(box.getByText("設定を確かめられませんでした")).toBeVisible();
  await expect(toggle).toBeDisabled();
});

test("追跡を断るブラウザでも、ログインしていればアカウントの記録を止められる", async ({
  page,
}) => {
  await page.goto("/edit");
  await loginAsFreshViewer(page);
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {
      get: () => true,
    })
  );
  await page.goto("/privacy#research-stats");
  const box = page.locator("#research-stats-control");
  await expect(box.getByText("このブラウザからは送っていません")).toBeVisible();
  const toggle = box.getByRole("switch");
  await toggle.uncheck();
  await expect(toggle).toBeEnabled();
  expect(
    await (await page.request.get("/api/research/recording")).json()
  ).toMatchObject({ recording: false });
});
