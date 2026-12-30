/** 今開ける PR のデモ (#1614) の選び方。 */
import { afterEach, expect, it, vi } from "vitest";

import { demoUrl, fetchDemos } from "../src/lib/admin/demos";
import { appAuth } from "../src/lib/github/gist";

type Status = { state: string; environment_url?: string };

/** 新しい順の配信。`status` を省くと成功。 */
function github(
  deployments: { number: number; status?: Status }[],
  pulls: { number: number; title: string }[] = []
) {
  const fetched = vi.fn((url: string) => {
    const { pathname } = new URL(url);
    const id = /deployments\/(\d+)\/statuses$/.exec(pathname)?.[1];
    if (id !== undefined) {
      const { number, status } = deployments[Number(id)]!;
      return Promise.resolve(
        Response.json([
          status ?? { state: "success", environment_url: demoUrl(number) },
        ])
      );
    }
    return Promise.resolve(
      Response.json(
        pathname.endsWith("/pulls")
          ? pulls
          : // 実物の形。ref はブランチの名前で、PR の番号は status の URL にしか無い。
            deployments.map((_, id) => ({ id, ref: `claude/topic-${id}` }))
      )
    );
  });
  vi.stubGlobal("fetch", fetched);
  return fetched;
}
const demos = () =>
  fetchDemos("https://api.github.com", appAuth("id", "secret"));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("同じ場所では、最後に成功した配信の PR だけが残る", async () => {
  github([
    { number: 23, status: { state: "failure" } },
    { number: 13 },
    { number: 3 },
    { number: 5, status: { state: "in_progress", environment_url: "" } },
    { number: 14 },
  ]);
  expect([...(await demos()).urls.keys()].sort()).toEqual([13, 14]);
});

it("決まった形でない URL は、リンクにしない", async () => {
  github(
    [
      "https://example.com/",
      "https://pr7-demo.p5stage.org.example.com/_demo/login",
      "https://pr7-demo.p5stage.org/",
      "https://pr07-demo.p5stage.org/_demo/login",
    ].map((environment_url) => ({
      number: 7,
      status: { state: "success", environment_url },
    }))
  );
  expect((await demos()).urls.size).toBe(0);
});

it("開いている PR は、デモのあるものだけを、題の頭を外して返す", async () => {
  github(
    [{ number: 7 }],
    [
      { number: 9, title: "fix: 乙" },
      { number: 7, title: "feat(web)!: 甲" },
    ]
  );
  expect((await demos()).open).toEqual([
    {
      kind: "feature",
      title: "甲",
      number: 7,
      url: "https://github.com/shinyaoguri/p5stage/pull/7",
    },
  ]);
});

it("デモが 1 つも無ければ PR の一覧を読まず、読めなければ無いものとして続ける", async () => {
  const fetched = github([]);
  expect((await demos()).open).toEqual([]);
  expect(fetched).toHaveBeenCalledTimes(1);

  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  expect((await demos()).urls.size).toBe(0);
});
