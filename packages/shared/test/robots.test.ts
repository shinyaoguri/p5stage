/**
 * `/robots.txt` の中身 (#680 / ADR 0107)。
 *
 * 文字列の見た目ではなく、クローラが読んだときの意味で確かめる。RFC 9309 の読み方
 * (User-agent が合うグループを使い、無ければ `*`) で、各クローラが `/` を取りに来てよいかを見る。
 */

import { describe, expect, it } from "vitest";

import {
  AI_TRAINING_CRAWLERS,
  closedRobotsTxt,
  robotsResponse,
  siteRobotsTxt,
} from "../src/robots";

interface Group {
  readonly agents: string[];
  readonly rules: { readonly allow: boolean; readonly path: string }[];
}

/** RFC 9309 のグループに分ける (続く User-agent 行は同じグループに入る)。 */
function parseGroups(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let inAgents = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (line === "") continue;
    const separator = line.indexOf(":");
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (key === "user-agent") {
      if (!inAgents || current === null) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      inAgents = true;
    } else if ((key === "allow" || key === "disallow") && current !== null) {
      current.rules.push({ allow: key === "allow", path: value });
      inAgents = false;
    }
  }
  return groups;
}

/** そのクローラが `path` を取りに来てよいか (最長一致、同じ長さなら Allow を優先)。 */
function allowed(text: string, agent: string, path: string): boolean {
  const groups = parseGroups(text);
  const group =
    groups.find((candidate) =>
      candidate.agents.includes(agent.toLowerCase())
    ) ?? groups.find((candidate) => candidate.agents.includes("*"));
  if (group === undefined) return true;
  const matches = group.rules
    .filter((rule) => rule.path !== "" && path.startsWith(rule.path))
    .sort(
      (a, b) =>
        b.path.length - a.path.length || Number(b.allow) - Number(a.allow)
    );
  return matches[0]?.allow ?? true;
}

/** 検索用・利用者の依頼で取りに来るクローラ。本体では通す。 */
const SEARCH_CRAWLERS = [
  "Googlebot",
  "Bingbot",
  "Applebot",
  "DuckDuckBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
];

describe("siteRobotsTxt (本体)", () => {
  it.each(AI_TRAINING_CRAWLERS)("学習用の %s はサイト全体を断る", (agent) => {
    expect(allowed(siteRobotsTxt(), agent, "/")).toBe(false);
    expect(allowed(siteRobotsTxt(), agent, "/@someone/sketch")).toBe(false);
  });

  it.each(SEARCH_CRAWLERS)("検索用の %s は通す", (agent) => {
    expect(allowed(siteRobotsTxt(), agent, "/")).toBe(true);
    expect(allowed(siteRobotsTxt(), agent, "/explore")).toBe(true);
  });

  it("一覧に無い名乗りのクローラも通す (断るのは一覧の学習用だけ)", () => {
    expect(allowed(siteRobotsTxt(), "SomeNewBot", "/")).toBe(true);
  });

  it("学習用の一覧に検索用の名乗りが紛れていない", () => {
    const training = AI_TRAINING_CRAWLERS.map((agent) => agent.toLowerCase());
    for (const agent of SEARCH_CRAWLERS) {
      expect(training).not.toContain(agent.toLowerCase());
    }
  });
});

describe("closedRobotsTxt (実行オリジン・アセット配信)", () => {
  it.each([...AI_TRAINING_CRAWLERS, ...SEARCH_CRAWLERS, "SomeNewBot"])(
    "%s も含めてすべてのクローラを断る",
    (agent) => {
      expect(allowed(closedRobotsTxt(), agent, "/")).toBe(false);
      expect(allowed(closedRobotsTxt(), agent, "/a/0123")).toBe(false);
    }
  );
});

describe("robotsResponse", () => {
  it("本文を UTF-8 のテキストとして返す", async () => {
    const response = robotsResponse(closedRobotsTxt());

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8"
    );
    expect(await response.text()).toBe(closedRobotsTxt());
  });
});
