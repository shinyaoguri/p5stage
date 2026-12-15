// エージェントの操作の方針 (docs/agent-operations.md) の「代表例と設定の照合」の表を、
// Claude Code の共有の設定 (.claude/settings.json) と突き合わせる (#791 / ADR 0141)。
//
// 方針の正本は文書で、設定はそれを写したもの。設定だけを変えて表が古くなる・表だけを直して設定が
// 追いつかない、のどちらもここで落とす。破壊的な操作や公開の操作は実行せず、コマンドの文字列を
// 設定の規則に当てた判定だけを見る。
//
// 判定は Claude Code (2.1.348 で確かめた) の規則の照合を写す:
// - `Bash(<語>:*)` は前方一致。コマンドが語そのものか、語の後ろに空白が続くとき当たる
// - それ以外で `*` を含む規則は、`*` を任意の文字列とした全体一致
// - どれも含まない規則は完全一致
// - deny → ask → allow の順に見て、最初に当たったものになる。どれにも当たらなければ「無し」
// - `&&`・`||`・`;`・`|` でつないだコマンドは部分ごとに判定し、いちばん強いものを採る
//   (deny > ask > 無し > allow。1 つでも規則に無い部分があれば確認が出るので、無しは allow より強い)
// 引用符の中の区切りや、本体が外す環境変数の前置きは扱わない (表の例では使わない)。

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Verdict = "allow" | "ask" | "deny" | "無し";
type Category = "通常" | "要確認" | "禁止";
type Rules = Record<"allow" | "ask" | "deny", string[]>;

interface Row {
  command: string;
  category: Category;
  verdict: Verdict;
  note: string;
}

const settings: { permissions: Rules } = JSON.parse(
  readFileSync(new URL("../../.claude/settings.json", import.meta.url), "utf8")
);
const doc = readFileSync(
  new URL("../../docs/agent-operations.md", import.meta.url),
  "utf8"
);

/** 規則 1 つがコマンド (区切りを含まない 1 部分) に当たるか。 */
function ruleMatches(rule: string, command: string): boolean {
  const content = /^Bash\((.+)\)$/.exec(rule)?.[1]?.trim();
  if (content === undefined) return false;
  const cmd = command.trim();
  if (content.endsWith(":*")) {
    const prefix = content.slice(0, -2);
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }
  if (content.includes("*")) {
    const escaped = content
      .split("*")
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${escaped.join(".*")}$`).test(cmd);
  }
  return cmd === content;
}

const STRENGTH: Record<Verdict, number> = {
  allow: 0,
  無し: 1,
  ask: 2,
  deny: 3,
};

/** コマンド全体の判定。 */
function verdict(rules: Rules, command: string): Verdict {
  const parts = command
    .split(/&&|\|\||;|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
  const each = parts.map((part): Verdict => {
    for (const behavior of ["deny", "ask", "allow"] as const) {
      if (rules[behavior].some((rule) => ruleMatches(rule, part)))
        return behavior;
    }
    return "無し";
  });
  return each.reduce((a, b) => (STRENGTH[b] > STRENGTH[a] ? b : a), "allow");
}

/** 「代表例と設定の照合」の節の表を読む。 */
function readTable(markdown: string): Row[] {
  const section = markdown.split(/^## /m).find((s) => s.startsWith("代表例"));
  if (!section) throw new Error("「## 代表例と設定の照合」の節が無い");
  const rows: Row[] = [];
  for (const line of section.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const cells = line.split("|").map((c) => c.trim());
    // 行頭と行末の `|` の外側の空文字を除くと、コマンド・区分・判定・補足の 4 つ
    const [command, category, verdictCell, note] = cells.slice(1, -1);
    if (command === undefined || verdictCell === undefined)
      throw new Error(`表の行の列が足りない: ${line}`);
    rows.push({
      command: command.replace(/^`|`$/g, ""),
      category: category as Category,
      verdict: verdictCell.replace(/^`|`$/g, "") as Verdict,
      note: note ?? "",
    });
  }
  return rows;
}

const rows = readTable(doc);

describe("規則の照合 (Claude Code の写し)", () => {
  it("`:*` は語の切れ目までの前方一致", () => {
    expect(ruleMatches("Bash(git push:*)", "git push")).toBe(true);
    expect(ruleMatches("Bash(git push:*)", "git push origin x")).toBe(true);
    expect(ruleMatches("Bash(git push:*)", "git pushy")).toBe(false);
  });

  it("`*` は任意の文字列で、全体に当てる", () => {
    expect(ruleMatches("Bash(git push *+*)", "git push origin +x")).toBe(true);
    expect(ruleMatches("Bash(git push *+*)", "git push origin x")).toBe(false);
    expect(ruleMatches("Bash(git push *--tags*)", "git push --tags")).toBe(
      true
    );
  });

  it("つないだコマンドはいちばん強い判定になる", () => {
    const rules: Rules = {
      allow: ["Bash(npm test:*)"],
      ask: [],
      deny: ["Bash(npx wrangler deploy:*)"],
    };
    expect(verdict(rules, "npm test && npx wrangler deploy")).toBe("deny");
    expect(verdict(rules, "npm test && ls")).toBe("無し");
    expect(verdict(rules, "npm test")).toBe("allow");
  });
});

describe("docs/agent-operations.md の代表例", () => {
  it("3 つの区分がそろって並んでいる", () => {
    expect(rows.length).toBeGreaterThanOrEqual(20);
    for (const category of ["通常", "要確認", "禁止"])
      expect(rows.map((r) => r.category)).toContain(category);
    for (const row of rows) {
      expect(["通常", "要確認", "禁止"]).toContain(row.category);
      expect(["allow", "ask", "deny", "無し"]).toContain(row.verdict);
    }
  });

  // #791 の完了条件が挙げた代表 (通常のテスト・force push・手動のデプロイ)
  it.each([
    ["npm test", "通常", "allow"],
    ["git push -f origin chore/x", "要確認", "ask"],
    ["npx wrangler deploy", "禁止", "deny"],
  ])("%s は %s で、設定は %s", (command, category, expected) => {
    expect(rows).toContainEqual(
      expect.objectContaining({ command, category, verdict: expected })
    );
  });

  it.each(rows.map((r) => [r.command, r] as const))(
    "%s: 表の判定がいまの設定と一致する",
    (_, row) => {
      expect(verdict(settings.permissions, row.command)).toBe(row.verdict);
    }
  );

  it.each(rows.map((r) => [r.command, r] as const))(
    "%s: 区分と判定が食い違うなら「指示だけ」と書いてある",
    (_, row) => {
      const expected: Record<Category, Verdict[]> = {
        通常: ["allow", "無し"],
        要確認: ["ask", "deny"],
        禁止: ["deny"],
      };
      if (row.category === "通常") {
        // 通常の操作を設定で止めていたら、設定か区分のどちらかが誤り
        expect(expected.通常).toContain(row.verdict);
      } else if (!expected[row.category].includes(row.verdict)) {
        expect(row.note).toContain("指示だけ");
      }
    }
  );
});
