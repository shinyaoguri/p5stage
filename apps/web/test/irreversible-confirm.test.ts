/** Beta の画面では、戻せない操作の問いの代わりに本番への案内を出す (#1235 / ADR 1214)。 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteCollection } from "../src/scripts/studios/studio-forms";
import type { ConfirmOptions } from "../src/scripts/ui/confirm-dialog";
import {
  askIrreversible,
  productionUrlFromBeta,
} from "../src/scripts/ui/irreversible-confirm";

const askConfirm = vi.hoisted(() =>
  vi.fn<(options: ConfirmOptions) => Promise<boolean>>()
);
vi.mock("../src/scripts/ui/confirm-dialog", () => ({ askConfirm }));

const BETA = "https://beta.p5stage.org";
const PATH = "/studios/abc?tab=1#danger";
const run = vi.fn(async () => null);
const question: ConfirmOptions = {
  title: "消しますか",
  body: "",
  confirmLabel: "削除する",
  danger: true,
  run,
};
let open: ReturnType<typeof vi.fn>;

function visit(href: string) {
  vi.stubGlobal("location", { href, assign: vi.fn() });
}
beforeEach(() => {
  askConfirm.mockReset().mockResolvedValue(true);
  run.mockClear();
  open = vi.fn();
  vi.stubGlobal("window", { open });
});
afterEach(() => vi.unstubAllGlobals());

describe("Beta では", () => {
  beforeEach(() => visit(BETA + PATH));

  it("元の問いを出さず、選べば本番の同じ画面を新しいタブで開く", async () => {
    expect(await askIrreversible(question)).toBe(false);
    expect(askConfirm).toHaveBeenCalledOnce();
    const shown = askConfirm.mock.calls[0]![0];
    expect(shown.title).toBe("「削除する」は Beta ではできません");
    expect(shown.confirmLabel).toBe("本番で開く");
    // 元の処理を渡すと、案内の答えで消えてしまう。
    expect(shown.run).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(
      "https://p5stage.org" + PATH,
      "_blank",
      "noopener"
    );
  });

  it("閉じれば何も開かない", async () => {
    askConfirm.mockResolvedValue(false);
    expect(await askIrreversible(question)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("コレクションの削除は API を呼ばない", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await deleteCollection("s", "c", {} as Element);
    expect(fetch).not.toHaveBeenCalled();
  });
});

it.each([
  "https://p5stage.org",
  "https://dev.p5stage.org",
  "http://localhost:4321",
])("%s では、元の問いをそのまま出す", async (origin) => {
  visit(origin + PATH);
  expect(productionUrlFromBeta(origin + PATH)).toBeNull();
  expect(await askIrreversible(question)).toBe(true);
  expect(askConfirm).toHaveBeenCalledWith(question);
  expect(open).not.toHaveBeenCalled();
});
