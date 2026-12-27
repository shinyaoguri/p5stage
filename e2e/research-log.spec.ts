/**
 * 研究用の操作の記録を、本体の API から研究用の Worker まで通す (#1341 / ADR 0815)。
 *
 * 約束ごとは単体テスト (`apps/web/test/research-api.test.ts`) が見る。ここで見るのは、別々に動く
 * 2 つの Worker が service binding でつながり、本人が止める・取り出す・消せること。
 */

import { expect, test } from "@playwright/test";

import { loginAsFreshViewer } from "./helpers";
import { WEB_ORIGIN } from "./origins";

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
