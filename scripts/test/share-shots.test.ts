import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";

import {
  fingerprint,
  MARKER,
  readLedger,
  shareShots,
  type Shot,
} from "../share-shots.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const url = (digit: string, ext = "png") =>
  `https://i.gyazo.com/${digit.repeat(32)}.${ext}`;
const bot = { login: "github-actions[bot]" };

/** 場面と中身。中身が null なら撮れていない。 */
function run(
  scenes: Record<string, string | null>,
  options: {
    ledger?: Map<string, string>;
    alive?: boolean;
    statuses?: number[];
  } = {}
) {
  const shots = Object.keys(scenes).map((file) => ({
    file,
    caption: `場面 ${file}`,
  }));
  const statuses = [...(options.statuses ?? [])];
  const upload = vi.fn(async (shot: Shot) => {
    const status = statuses.shift() ?? 200;
    return status === 200
      ? { status, url: `https://i.gyazo.com/new-${shot.file}` }
      : { status, message: "だめ" };
  });
  const result = shareShots({
    shots,
    read: (file) => {
      const text = scenes[file];
      return text == null ? null : bytes(text);
    },
    ledger: options.ledger ?? new Map(),
    isAlive: async () => options.alive ?? true,
    upload,
  });
  return result.then((value) => ({ ...value, upload }));
}

it("前に貼った画像と 1 バイトも違わなければ、上げずにその URL を貼る", async () => {
  const ledger = new Map([[fingerprint(bytes("同じ")), url("a")]]);
  const { shared, uploads, reused, upload } = await run(
    { "same.png": "同じ", "changed.png": "同じ?" },
    { ledger }
  );
  expect(shared.map((s) => s.url)).toEqual([
    url("a"),
    "https://i.gyazo.com/new-changed.png",
  ]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect({ uploads, reused }).toEqual({ uploads: 1, reused: 1 });
});

it("Gyazo から消えた画像は使い回さず、上げ直す", async () => {
  const ledger = new Map([[fingerprint(bytes("同じ")), url("a")]]);
  const { shared } = await run({ "x.png": "同じ" }, { ledger, alive: false });
  expect(shared[0]?.url).toBe("https://i.gyazo.com/new-x.png");
});

it("1 回の撮影の中で同じ画像が重なれば、上げるのは 1 度だけ", async () => {
  const { shared, upload } = await run({ "a.png": "同じ", "b.png": "同じ" });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(shared).toHaveLength(2);
});

it("上限に達したら以降は上げず、使い回せる画像は貼る", async () => {
  const ledger = new Map([[fingerprint(bytes("前と同じ")), url("a")]]);
  const { shared, missing, limited, upload } = await run(
    { "1.png": "1", "2.png": "2", "3.png": "3", "4.png": "前と同じ" },
    { ledger, statuses: [200, 429] }
  );
  expect(upload).toHaveBeenCalledTimes(2);
  expect(shared.map((s) => s.caption)).toEqual(["場面 1.png", "場面 4.png"]);
  expect(limited).toBe(true);
  expect(missing).toEqual([expect.stringContaining("2 枚")]);
});

it("トークンが受け付けられなければ以降は上げない。一時的な失敗なら続ける", async () => {
  const token = await run({ "1.png": "1", "2.png": "2" }, { statuses: [401] });
  expect(token.upload).toHaveBeenCalledTimes(1);
  expect(token.limited).toBe(false);
  expect(token.missing).toEqual([expect.stringContaining("2 枚")]);

  const flaky = await run({ "1.png": "1", "2.png": "2" }, { statuses: [502] });
  expect(flaky.upload).toHaveBeenCalledTimes(2);
  expect(flaky.shared).toHaveLength(1);
  expect(flaky.missing).toEqual([expect.stringContaining("HTTP 502")]);
});

it("撮れていない場面は、上げずに知らせる", async () => {
  const { missing, upload } = await run({ "x.png": null });
  expect(upload).not.toHaveBeenCalled();
  expect(missing).toEqual(["場面 x.png (撮れていない)"]);
});

it("台帳は CI の証跡のコメントだけから作り、同じ画像は新しい方を採る", () => {
  const line = (hash: string, to: string) =>
    `![説明 [a](b) (390)](${to})<!-- ${hash.repeat(16)} -->`;
  const ledger = readLedger([
    { user: bot, body: `${MARKER}\n${line("1", url("a"))}` },
    {
      user: bot,
      body: `${MARKER}\n${line("1", url("b"))}\n${line("2", url("c", "webp"))}`,
    },
    { user: { login: "someone" }, body: `${MARKER}\n${line("3", url("d"))}` },
    { user: bot, body: line("4", url("e")) },
    { user: bot, body: `${MARKER}\n${line("5", "https://example.com/x.png")}` },
    // 指紋を添える前のコメント
    { user: bot, body: `${MARKER}\n![x](${url("f")})` },
    { user: null, body: null },
  ]);
  expect([...ledger]).toEqual([
    ["1".repeat(16), url("a")],
    ["2".repeat(16), url("c", "webp")],
  ]);
});

it("CI が書くコメントを、台帳として読み戻せる", async () => {
  const { jobs } = parse(
    readFileSync(
      new URL("../../.github/workflows/ci.yml", import.meta.url),
      "utf8"
    )
  );
  const step = jobs.shots.steps.find(
    (s: { name?: string }) => s.name === "証跡を PR にコメント"
  );
  const hash = fingerprint(bytes("画像"));
  const files: Record<string, string> = {
    "shots.tsv": `説明\t${url("a")}\t${hash}\n`,
  };
  let body = "";
  const AsyncFunction = (async () => undefined).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<void>;
  await new AsyncFunction(
    "require",
    "context",
    "github",
    "process",
    step.with.script
  )(
    () => ({
      existsSync: (path: string) => path in files,
      readFileSync: (path: string) => files[path],
    }),
    { repo: {}, issue: { number: 1 }, sha: "0".repeat(40) },
    {
      rest: {
        issues: {
          listComments: async () => ({ data: [] }),
          createComment: async (comment: { body: string }) => {
            body = comment.body;
          },
        },
      },
    },
    { env: { SHOTS_OUTCOME: "success" } }
  );
  expect([...readLedger([{ user: bot, body }])]).toEqual([[hash, url("a")]]);
});
