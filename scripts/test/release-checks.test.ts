/**
 * 持ち主が昇格の前に見ることの Issue (scripts/release-checks.mjs / ADR 1576)。gh は呼ばず、Issue の入れ物を
 * 手元に持って、配信のたびに開け閉めされる様子を見る。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { KIND_LABELS } from "../../apps/web/src/lib/admin/deployments.ts";
// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as checks from "../release-checks.mjs";

type Row = { text: string; checked: boolean };
type Issue = { number: number; title: string; body: string };
type Target = {
  number: number | null;
  title: string;
  body: string;
  changed: boolean;
} | null;
type Change = {
  kind: string;
  title: string;
  number: number | null;
  url: string;
};
type Versions = {
  sha: { production: string; beta: string; dev: string };
  betaRun: number;
  deployedAt: { production: string; beta: string; dev: string };
  waiting: { production: Change[]; beta: Change[]; dev: Change[] };
};
const { ALWAYS, HEADING, KINDS, checksIn, parseIssue, plan } = checks as {
  ALWAYS: string[];
  HEADING: string;
  KINDS: Record<string, string>;
  checksIn: (number: number, body: string) => string[];
  parseIssue: (
    issue: Issue
  ) => { kind: string; rows: Row[]; betaOnly: Row[]; later: string[] } | null;
  plan: (
    repo: string,
    versions: Versions,
    issues: Issue[],
    bodyOf: (number: number) => string
  ) => {
    production: Target;
    beta: Target;
    closing: { number: number; kind: string }[];
  };
};

/** main に入った PR を 1, 2, 3 … とし、環境ごとに「どの PR まで出ているか」で版を表す。 */
const sha = (n: number) => String(n).padStart(40, "0");
const change = (number: number): Change => ({
  kind: ["other", "feature", "fix"][number % 3]!,
  title: `変更${number}`,
  number,
  url: `https://github.com/o/r/pull/${number}`,
});
function versions(production: number, beta: number, dev: number, main = dev) {
  const between = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => change(from + i + 1));
  return {
    sha: { production: sha(production), beta: sha(beta), dev: sha(dev) },
    betaRun: 7,
    deployedAt: {
      production: "2026-12-26T06:46:49Z",
      beta: "2026-12-26T06:29:38Z",
      dev: "2026-12-29T15:01:00Z",
    },
    waiting: {
      production: between(production, beta),
      beta: between(beta, dev),
      dev: between(dev, main),
    },
  };
}

/** GitHub の代わり。`stopAfter` 回だけ書いて落ちる。 */
function github(pulls: Record<number, string>) {
  const issues = new Map<number, Issue & { open: boolean }>();
  const readPulls: number[] = [];
  let next = 100;
  const open = () => [...issues.values()].filter((issue) => issue.open);
  return {
    readPulls,
    run(at: Versions, stopAfter = Infinity) {
      const { production, beta, closing } = plan("o/r", at, open(), (n) => {
        readPulls.push(n);
        return pulls[n] ?? "";
      });
      const writes = [
        ...[production, beta].flatMap((target) => {
          if (!target?.changed) return [];
          const number = target.number ?? next++;
          return [
            () =>
              issues.set(number, {
                number,
                title: target.title,
                body: target.body,
                open: true,
              }),
          ];
        }),
        ...closing.map(({ number }) => () => {
          issues.get(number)!.open = false;
        }),
      ];
      writes.slice(0, stopAfter).forEach((write) => write());
      return writes.length;
    },
    /** 開いている Issue の行。毎回見る行は省く。 */
    see(kind: "beta" | "production") {
      const found = open().filter((issue) => parseIssue(issue)?.kind === kind);
      expect(found.length).toBeLessThanOrEqual(1);
      if (!found[0]) return null;
      const { rows, later } = parseIssue(found[0])!;
      return {
        rows: rows
          .filter(({ text }) => !ALWAYS.includes(text))
          .map(({ text, checked }) => `${checked ? "x" : "_"} ${text}`),
        later,
      };
    },
    issues: open,
    bodies: () => open().map(({ body }) => body),
    titles: () => open().map(({ title }) => title),
    always: () =>
      open()
        .flatMap((issue) => parseIssue(issue)!.rows)
        .filter(({ text }) => ALWAYS.includes(text))
        .map(({ checked }) => checked),
    edit(change: (body: string) => string) {
      for (const issue of open()) issue.body = change(issue.body);
    },
  };
}
const check = (text: string) => (body: string) =>
  body.replace(`- [ ] ${text}`, `- [x] ${text}`);
const pr = (...rows: string[]) =>
  `## 目的\n\n- 甲\n\n${HEADING}\n\n${rows.map((r) => `- ${r}`).join("\n")}\n\n---\n- 署名`;

describe("PR の本文から読む", () => {
  it("節の行だけを取り出し、PR の番号を付ける", () => {
    expect(checksIn(5, pr("甲", "乙 (#5)"))).toEqual(["甲 (#5)", "乙 (#5)"]);
    expect(checksIn(5, pr("甲").replaceAll("\n", "\r\n"))).toEqual(["甲 (#5)"]);
  });

  it("節が無い・説明のコメントだけなら、何も足さない", () => {
    expect(checksIn(5, "## 目的\n\n- 甲")).toEqual([]);
    const template = readFileSync(".github/pull_request_template.md", "utf8");
    expect(template).toContain(`\n${HEADING}\n`);
    expect(checksIn(5, template)).toEqual([]);
  });
});

describe("配信のたびに Issue を合わせる", () => {
  it("Dev に出た PR の行を足し、同じ種類の行を続けて並べる", () => {
    const gh = github({
      1: pr("**保存** 甲"),
      2: pr("**テーマ** 乙", "ベータで: 丙"),
      3: pr("**保存** 丁"),
    });
    gh.run(versions(0, 0, 2, 3));
    expect(gh.see("beta")).toEqual({
      rows: ["_ **保存** 甲 (#1)", "_ **テーマ** 乙 (#2)"],
      later: ["丙 (#2)"],
    });
    expect(gh.see("production")).toBeNull();
    gh.run(versions(0, 0, 3));
    expect(gh.see("beta")!.rows).toEqual([
      "_ **保存** 甲 (#1)",
      "_ **保存** 丁 (#3)",
      "_ **テーマ** 乙 (#2)",
    ]);
  });

  it("変わりが無ければ書かない。人が付けたチェック・足した行・消した行を保つ", () => {
    const gh = github({ 1: pr("甲", "乙"), 2: pr("丙") });
    gh.run(versions(0, 0, 1));
    expect(gh.run(versions(0, 0, 1))).toBe(0);
    gh.edit((body) =>
      check("甲 (#1)")(body)
        .replace("- [ ] 乙 (#1)", "- [ ] 手で足した")
        .replaceAll("\n", "\r\n")
    );
    expect(gh.run(versions(0, 0, 1))).toBe(0);
    gh.run(versions(0, 0, 2));
    expect(gh.see("beta")!.rows).toEqual([
      "x 甲 (#1)",
      "_ 手で足した",
      "_ 丙 (#2)",
    ]);
    expect(gh.readPulls).toEqual([1, 2]);
  });

  it("タイトルに、並んでいる行の種類を入れる。毎回見る行の種類は出さない", () => {
    const gh = github({
      1: pr("**保存** 甲", "**保存** 乙", "種類の無い行"),
      2: pr("**テーマ** 丙", "**系譜** 丁", "**解説** 戊", "**検索** 己"),
    });
    gh.run(versions(0, 0, 1));
    expect(gh.titles()).toEqual(["ベータに配る前に開発環境で見る: 保存"]);
    gh.run(versions(0, 0, 2));
    expect(gh.titles()).toEqual([
      "ベータに配る前に開発環境で見る: 保存・テーマ・系譜・解説 ほか",
    ]);
    gh.edit((body) => body.replaceAll("- [ ] **保存**", "- [x] **保存**"));
    gh.run(versions(0, 2, 2));
    expect(gh.titles()).toEqual([
      "本番に出す前にベータで見る: テーマ・系譜・解説・検索",
    ]);
    gh.edit((body) => body.replace(/^- \[ \] \*\*(?!毎回).*\n/gm, ""));
    gh.run(versions(0, 2, 2));
    expect(gh.titles()).toEqual(["本番に出す前にベータで見る"]);
  });

  it("出る変更を種類ごとに畳んで載せ、見ることの行とは混ぜない", () => {
    const gh = github({ 1: pr("甲") });
    const at = versions(0, 0, 4);
    at.waiting.beta[0]!.title = "<details> を閉じる";
    gh.run(at);
    expect(gh.run(at)).toBe(0);
    expect(gh.see("beta")).toEqual({ rows: ["_ 甲 (#1)"], later: [] });
    const [body] = gh.bodies();
    expect(body).toContain("## 出るもの (4 件)");
    expect(body).toContain("<summary>新機能 2 件</summary>");
    expect(body).toContain("<summary>修正 1 件</summary>");
    expect(body).toContain("- 変更2 ([#2](https://github.com/o/r/pull/2))");
    expect(body).toContain("- &#60;details&#62; を閉じる");
    expect(body).toContain("本番はベータと同じ版");
    expect(body).toContain("(12/30 00:01 に開発環境へ出た版)");
    gh.run(versions(0, 3, 4));
    const [production, beta] = ["昇格する", "配る"].map((action) =>
      gh.bodies().find((b) => b.includes(`\n## ${action}\n`))!
    );
    expect(production).toContain("## 出るもの (3 件)");
    expect(beta).toContain("## 出るもの (1 件)");
    expect(beta).not.toContain("本番はベータと同じ版");
    // Run workflow の SHA の欄へ貼る、いま開発環境に出ている版 (#1601)
    expect(beta).toContain("```\n" + sha(4) + "\n```");
  });

  it("変更が多くても、Issue の本文の上限を超えない", () => {
    const gh = github({});
    const at = versions(0, 0, 2000);
    for (const change of at.waiting.beta) {
      change.title = "題".repeat(60);
      change.url = `https://github.com/shinyaoguri/p5stage/pull/${change.number}`;
    }
    gh.run(at);
    const [body] = gh.bodies();
    expect(body!.length).toBeLessThan(60_000);
    expect(body).toContain("## 出るもの (2000 件)");
    expect(body).toContain("古い 1700 件");
    expect(body).toContain("/pull/2000)");
  });

  it("種類の名前と並びは、管理画面と同じ", () => {
    expect(KINDS).toEqual(KIND_LABELS);
    expect(Object.keys(KINDS)).toEqual(Object.keys(KIND_LABELS));
  });

  it("ベータへ配ると閉じ、残した行とベータで見る行が次へ移る。配っていない PR の行は残る", () => {
    const gh = github({
      1: pr("甲", "https://dev.p5stage.org/ja/edit で乙", "ベータで: 丙"),
      2: pr("丁", "戊", "ベータで: 己"),
    });
    gh.run(versions(0, 0, 2));
    gh.edit((body) => check("丁 (#2)")(check("甲 (#1)")(body)));
    gh.run(versions(0, 1, 2));
    expect(gh.see("production")!.rows).toEqual([
      "_ https://beta.p5stage.org/ja/edit で乙 (#1)",
      "_ 丙 (#1)",
    ]);
    expect(gh.see("beta")).toEqual({
      rows: ["x 丁 (#2)", "_ 戊 (#2)"],
      later: ["己 (#2)"],
    });
  });

  it("ベータだけの機能の行は分けて並べ、ベータへ配っても本番の確認へ移さない", () => {
    const gh = github({
      1: pr(
        "**保存** 甲",
        "ベータだけ: **ライブ** 乙",
        "ベータだけ: **ライブ** 丙"
      ),
      2: pr("ベータだけ: **スタジオ** 丁"),
    });
    const betaOnly = () =>
      gh
        .issues()
        .flatMap((issue) => parseIssue(issue)!.betaOnly)
        .map(({ text, checked }) => `${checked ? "x" : "_"} ${text}`);
    gh.run(versions(0, 0, 2));
    expect(gh.see("beta")).toEqual({ rows: ["_ **保存** 甲 (#1)"], later: [] });
    expect(betaOnly()).toEqual([
      "_ **ライブ** 乙 (#1)",
      "_ **ライブ** 丙 (#1)",
      "_ **スタジオ** 丁 (#2)",
    ]);
    gh.edit((body) => check("**スタジオ** 丁 (#2)")(body));
    expect(gh.run(versions(0, 0, 2))).toBe(0);
    gh.run(versions(0, 1, 2));
    expect(gh.see("production")!.rows).toEqual(["_ **保存** 甲 (#1)"]);
    expect(gh.see("beta")!.rows).toEqual([]);
    expect(betaOnly()).toEqual(["x **スタジオ** 丁 (#2)"]);
  });

  it("人が頭に「ベータだけ: 」を付けた行も、次の更新で分ける", () => {
    const gh = github({ 1: pr("**ライブ** 甲", "ベータで: 乙") });
    gh.run(versions(0, 0, 1));
    gh.edit((body) =>
      body.replace("**ライブ** 甲", "ベータだけ: **ライブ** 甲")
    );
    gh.run(versions(0, 0, 1));
    expect(gh.see("beta")).toEqual({ rows: [], later: ["乙 (#1)"] });
    expect(gh.bodies()[0]).toContain("- [ ] **ライブ** 甲 (#1)");
  });

  it("本番へ昇格すると閉じ、差が無ければ次を開かない", () => {
    const gh = github({ 1: pr("甲") });
    gh.run(versions(0, 0, 1));
    gh.run(versions(0, 1, 1));
    expect(gh.see("beta")).toBeNull();
    expect(gh.see("production")!.rows).toEqual(["_ 甲 (#1)"]);
    gh.run(versions(1, 1, 1));
    expect(gh.see("production")).toBeNull();
  });

  it("昇格の前にベータへ配り直すと、行とチェックを保ち、毎回見る行だけを外す", () => {
    const gh = github({ 1: pr("甲"), 2: pr("乙") });
    gh.run(versions(0, 0, 1));
    gh.run(versions(0, 1, 2));
    gh.edit((body) => check("甲 (#1)")(check(ALWAYS[0]!)(body)));
    expect(gh.always()).toEqual([true, false, false]);
    gh.run(versions(0, 1, 2));
    expect(gh.always()).toEqual([true, false, false]);
    gh.run(versions(0, 2, 2));
    expect(gh.see("production")!.rows).toEqual(["x 甲 (#1)", "_ 乙 (#2)"]);
    expect(gh.always()).toEqual([false, false, false]);
  });

  it("どこで落ちても、次に動いたときに同じ形へ揃う", () => {
    const after = (stops: number[]) => {
      const gh = github({ 1: pr("甲", "ベータで: 乙"), 2: pr("丙") });
      gh.run(versions(0, 0, 2));
      for (const stop of stops) gh.run(versions(0, 1, 2), stop);
      gh.run(versions(0, 1, 2));
      return [gh.see("beta"), gh.see("production")];
    };
    const whole = after([]);
    for (const stops of [[0], [1], [2], [1, 1], [1, 1, 1]])
      expect(after(stops), stops.join()).toEqual(whole);
  });

  it("印の無い Issue には触れない", () => {
    const { closing } = plan(
      "o/r",
      versions(0, 0, 1),
      [{ number: 9, title: "", body: "- [ ] 手で立てた" }],
      () => ""
    );
    expect(closing).toEqual([]);
  });
});

it("ワークフローは、Issue を書いている途中で止まらない", () => {
  const { concurrency, permissions } = parse(
    readFileSync(".github/workflows/deployed-versions.yml", "utf8")
  );
  expect(concurrency["cancel-in-progress"]).toBe(false);
  expect(permissions.issues).toBe("write");
});
