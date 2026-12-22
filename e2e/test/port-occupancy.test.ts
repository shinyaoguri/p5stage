/**
 * E2E の固定ポートの持ち主の判定 (#58 / #1084)。
 *
 * 見るのは 3 つ — **この worktree のサーバは通す**ことと、**他の worktree のサーバは
 * 理由つきで止める**ことと、**この worktree のものでも inspector だけの占有は止める**こと。
 * 1 つ目が壊れると同じ worktree のサーバを使い回せなくなり、2 つ目が壊れると向こうの
 * サーバを黙って掴む元の症状に戻る。3 つ目が壊れると wrangler dev が起動できず、
 * どのポートのせいか分からないまま落ちる。
 *
 * `lsof` は呼ばない。出力の読み取りには実物から採った形の文字列を渡し、`.git` の
 * 有無は「作業ツリーの根の一覧」で差し替える。
 */

import { describe, expect, it } from "vitest";

import { E2E_PORTS } from "../origins";
import {
  classifyOwner,
  describeConflicts,
  parseCwds,
  parseListeners,
  type Occupant,
  type WatchedPort,
} from "../port-occupancy";

/** 本体と、その下に入れ子で置かれる worktree (`.claude/worktrees/`)。 */
const MAIN = "/Users/dev/p5stage";
const NESTED = `${MAIN}/.claude/worktrees/task-a`;
const NESTED_SIBLING = `${MAIN}/.claude/worktrees/task-ab`;
const ROOTS = [MAIN, NESTED, NESTED_SIBLING];

/** `.git` を持つのは作業ツリーの根だけ、という形のファイルシステム。 */
const hasGitEntry = (dir: string): boolean => ROOTS.includes(dir);

const WATCHED = [
  { port: 8790, role: "web" },
  { port: 8791, role: "preview" },
  { port: 8792, role: "偽 GitHub" },
  { port: 9330, role: "web の inspector", inspectorOf: 8790 },
  { port: 9331, role: "preview の inspector", inspectorOf: 8791 },
];

describe("classifyOwner", () => {
  it("cwd がこの worktree の根なら、自分のものとして通す", () => {
    // 偽 GitHub は根を cwd にして立つ。
    expect(classifyOwner(NESTED, NESTED, hasGitEntry)).toEqual({ kind: "own" });
  });

  it("cwd がこの worktree の下位でも、自分のものとして通す", () => {
    // wrangler dev は apps/web・apps/preview を cwd にして立つ。
    expect(classifyOwner(`${NESTED}/apps/web`, NESTED, hasGitEntry)).toEqual({
      kind: "own",
    });
  });

  it("根の末尾に区切りが付いていても同じに扱う", () => {
    // config は `new URL(".", import.meta.url)` から根を作るので、末尾に / が付く。
    expect(
      classifyOwner(`${NESTED}/apps/web`, `${NESTED}/`, hasGitEntry)
    ).toEqual({ kind: "own" });
  });

  it("別の worktree のプロセスは、その根つきで見分ける", () => {
    expect(
      classifyOwner(`${NESTED_SIBLING}/apps/web`, NESTED, hasGitEntry)
    ).toEqual({ kind: "other-worktree", root: NESTED_SIBLING });
  });

  it("名前が前方一致するだけの隣の worktree を、自分の下位と取り違えない", () => {
    // `task-ab` は文字列としては `task-a` で始まる。
    expect(classifyOwner(NESTED_SIBLING, NESTED, hasGitEntry)).toEqual({
      kind: "other-worktree",
      root: NESTED_SIBLING,
    });
  });

  it("本体から見て、入れ子の worktree のプロセスは自分のものではない", () => {
    // パスの上では本体の下位に居る。ここを通すと、本体で回したときに
    // worktree のサーバを掴む。
    expect(classifyOwner(`${NESTED}/apps/web`, MAIN, hasGitEntry)).toEqual({
      kind: "other-worktree",
      root: NESTED,
    });
  });

  it("入れ子の worktree から見て、本体のプロセスは自分のものではない", () => {
    expect(classifyOwner(`${MAIN}/apps/web`, NESTED, hasGitEntry)).toEqual({
      kind: "other-worktree",
      root: MAIN,
    });
  });

  it("どの作業ツリーにも属さないプロセスは、外のものとして見分ける", () => {
    expect(
      classifyOwner("/private/tmp/elsewhere", NESTED, hasGitEntry)
    ).toEqual({ kind: "outside", cwd: "/private/tmp/elsewhere" });
  });

  it("cwd が引けなかったら、分からないとする", () => {
    expect(classifyOwner(null, NESTED, hasGitEntry)).toEqual({
      kind: "unknown",
    });
  });

  it("`.git` を持たない置き場 (展開しただけのコピー) でも、下位は自分のものとして通す", () => {
    expect(
      classifyOwner("/srv/copy/apps/web", "/srv/copy", () => false)
    ).toEqual({ kind: "own" });
  });
});

describe("describeConflicts", () => {
  const occupant = (overrides: Partial<Occupant>): Occupant => ({
    port: 8790,
    pid: 100,
    command: "workerd",
    cwd: `${NESTED}/apps/web`,
    ...overrides,
  });

  it("誰も使っていなければ止めない", () => {
    expect(describeConflicts([], WATCHED, NESTED, hasGitEntry)).toBeNull();
  });

  it("この worktree のサーバだけなら止めない", () => {
    const occupants = [
      occupant({}),
      occupant({ port: 8792, pid: 101, command: "node", cwd: NESTED }),
    ];
    expect(
      describeConflicts(occupants, WATCHED, NESTED, hasGitEntry)
    ).toBeNull();
  });

  it("持ち主の cwd が引けないポートは、確かめられないので止めない", () => {
    expect(
      describeConflicts([occupant({ cwd: null })], WATCHED, NESTED, hasGitEntry)
    ).toBeNull();
  });

  it("別の worktree が使っていたら、ポート・役割・相手の根・pid を出して止める", () => {
    const message = describeConflicts(
      [occupant({ pid: 4242, cwd: `${NESTED_SIBLING}/apps/web` })],
      WATCHED,
      NESTED,
      hasGitEntry
    );

    expect(message).toContain("#58");
    expect(message).toContain(
      `別の worktree (${NESTED_SIBLING}) のプロセスが 8790 (web) を使っています`
    );
    expect(message).toContain("workerd / pid 4242");
    expect(message).toContain("kill 4242");
  });

  it("作業ツリーの外のプロセスが使っていたら、その cwd を出して止める", () => {
    const message = describeConflicts(
      [occupant({ port: 8792, pid: 7, command: "python3", cwd: "/srv/www" })],
      WATCHED,
      NESTED,
      hasGitEntry
    );

    expect(message).toContain(
      "作業ツリーの外 (cwd: /srv/www) のプロセスが 8792 (偽 GitHub) を使っています"
    );
  });

  it("自分のサーバと他人のサーバが混ざっていたら、他人の分だけを挙げる", () => {
    // 5 つのうち一部だけ取られている形。自分のサーバを止めろとは言わない。
    const message = describeConflicts(
      [
        occupant({ port: 8790, pid: 100 }),
        occupant({ port: 8792, pid: 200, cwd: MAIN }),
        occupant({ port: 8790, pid: 200, cwd: MAIN }),
      ],
      WATCHED,
      NESTED,
      hasGitEntry
    );

    expect(message).toContain(`別の worktree (${MAIN})`);
    expect(message).not.toContain("pid 100");
    // 同じプロセスが 2 つのポートを持っていても、止める相手は 1 回だけ挙げる。
    expect(message).toMatch(/kill 200$/);
  });

  it("この worktree のサーバが HTTP と inspector の両方を持っていれば、使い回せるので止めない", () => {
    // `test:e2e:ui` を開いたまま、もう 1 本回す形。
    const occupants = [
      occupant({ port: 8790, pid: 100 }),
      occupant({ port: 9330, pid: 100 }),
    ];
    expect(
      describeConflicts(occupants, WATCHED, NESTED, hasGitEntry)
    ).toBeNull();
  });

  it("この worktree のプロセスが inspector だけを使っていたら、番号・役割・pid を出して止める", () => {
    const message = describeConflicts(
      [occupant({ port: 9330, pid: 4347, command: "node" })],
      WATCHED,
      NESTED,
      hasGitEntry
    );

    expect(message).toContain("#1084");
    expect(message).toContain("9330 (web の inspector)");
    expect(message).toContain("node / pid 4347");
    expect(message).toContain("kill 4347");
    // 他の worktree の話ではないので、#58 の文面は混ぜない。
    expect(message).not.toContain("#58");
  });

  it("使い回せるのが別のサーバだけなら、対応しない inspector の占有は止める", () => {
    // web は立っているが preview は立っていない。preview の wrangler dev はこれから起動する。
    const message = describeConflicts(
      [
        occupant({ port: 8790, pid: 100 }),
        occupant({ port: 9330, pid: 100 }),
        occupant({ port: 9331, pid: 300, command: "node" }),
      ],
      WATCHED,
      NESTED,
      hasGitEntry
    );

    expect(message).toContain("9331 (preview の inspector)");
    expect(message).not.toContain("pid 100");
    expect(message).toContain("kill 300");
  });

  it("inspector の持ち主の cwd が引けなければ、確かめられないので止めない", () => {
    // 1 回目と 2 回目の lsof の間に終わったプロセスもこの形になる。
    expect(
      describeConflicts(
        [occupant({ port: 9330, cwd: null })],
        WATCHED,
        NESTED,
        hasGitEntry
      )
    ).toBeNull();
  });

  it("他の worktree の占有と自分の inspector の占有が重なったら、両方を挙げる", () => {
    const message = describeConflicts(
      [
        occupant({ port: 8791, pid: 200, cwd: `${NESTED_SIBLING}/apps/web` }),
        occupant({ port: 9330, pid: 300, command: "node" }),
      ],
      WATCHED,
      NESTED,
      hasGitEntry
    );

    expect(message).toContain(
      `別の worktree (${NESTED_SIBLING}) のプロセスが 8791 (preview) を使っています`
    );
    expect(message).toContain("kill 200");
    expect(message).toContain("9330 (web の inspector)");
    expect(message).toContain("kill 300");
  });
});

describe("E2E_PORTS", () => {
  const ports: readonly WatchedPort[] = E2E_PORTS;
  const inspectors = ports.filter(({ role }) => role.includes("inspector"));

  it("inspector はどれも、一覧にある HTTP のポートと対応づけてある", () => {
    // 対応が無いと、この worktree のプロセスが使っていても素通しになる。
    expect(inspectors).toHaveLength(3);
    const http = ports
      .filter(({ inspectorOf }) => inspectorOf === undefined)
      .map(({ port }) => port);
    for (const { inspectorOf } of inspectors) {
      expect(http).toContain(inspectorOf);
    }
  });

  it("inspector は、開発サーバが 9229 から順に探す範囲に置かない", () => {
    // 9230 から始めると、開発サーバを 2 つ立てただけで取られる。
    for (const { port } of inspectors) {
      expect(port).toBeGreaterThanOrEqual(9229 + 100);
    }
  });
});

describe("parseListeners", () => {
  it("プロセスごとに、待ち受けているポートを取得する", () => {
    const output = [
      "p4961",
      "cnode",
      "f12",
      "n*:8792",
      "p5120",
      "cworkerd",
      "f9",
      "n127.0.0.1:8790",
      "f10",
      "n[::1]:9230",
      "",
    ].join("\n");

    expect(parseListeners(output, [8790, 8792, 9230])).toEqual([
      { port: 8792, pid: 4961, command: "node" },
      { port: 8790, pid: 5120, command: "workerd" },
      { port: 9230, pid: 5120, command: "workerd" },
    ]);
  });

  it("同じプロセスが IPv4 と IPv6 の両方で待っていても 1 つにまとめる", () => {
    const output = [
      "p5120",
      "cworkerd",
      "f9",
      "n127.0.0.1:8790",
      "f10",
      "n[::1]:8790",
      "",
    ].join("\n");

    expect(parseListeners(output, [8790])).toEqual([
      { port: 8790, pid: 5120, command: "workerd" },
    ]);
  });

  it("同じポートを別々のプロセスが持っていたら、両方を取得する", () => {
    // IPv4 側と IPv6 側を別のプロセスが取っている形。片方だけ他人でも気付きたい。
    const output = [
      "p1",
      "cnode",
      "f3",
      "n127.0.0.1:8790",
      "p2",
      "cnode",
      "f3",
      "n[::1]:8790",
      "",
    ].join("\n");

    expect(parseListeners(output, [8790]).map(({ pid }) => pid)).toEqual([
      1, 2,
    ]);
  });

  it("見ていないポートは取得しない", () => {
    const output = ["p1", "cnode", "f3", "n*:18790", "f4", "n*:879", ""].join(
      "\n"
    );

    expect(parseListeners(output, [8790])).toEqual([]);
  });

  it("誰も待っていなければ (出力が空なら) 何も取得しない", () => {
    expect(parseListeners("", [8790])).toEqual([]);
  });
});

describe("parseCwds", () => {
  it("pid ごとの cwd を取得する", () => {
    const output = [
      "p4961",
      "fcwd",
      "n/private/tmp/other",
      "p5120",
      "fcwd",
      `n${NESTED}/apps/web`,
      "",
    ].join("\n");

    expect(parseCwds(output)).toEqual(
      new Map([
        [4961, "/private/tmp/other"],
        [5120, `${NESTED}/apps/web`],
      ])
    );
  });

  it("cwd が出なかったプロセスは載せない", () => {
    // 他の利用者のプロセスなど、pid は見えても cwd が読めない場合。
    expect(parseCwds(["p4961", ""].join("\n"))).toEqual(new Map());
  });
});
