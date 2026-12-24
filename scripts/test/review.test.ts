/**
 * PR を手元で立てるコマンド (#1242) の、立てる前の判定と worktree の扱い。
 *
 * サーバの起動は見ない (依存の取得と 3 つのサーバが要る)。ここで守るのは、確かめに来た人の
 * 手元を壊さないこと — 残した変更を上書きしない、fork のコードを動かさない、本物の GitHub へ
 * 向けない — と、使い回す worktree が毎回その PR の版になること。
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  assertTrusted,
  busyPorts,
  demoVars,
  needsInstall,
  parsePrNumber,
  prepareWorktree,
  reviewDir,
} from "../review.ts";

const EXAMPLE = readFileSync(
  new URL("../../apps/web/.dev.vars.example", import.meta.url),
  "utf8"
);

describe("parsePrNumber", () => {
  it("番号 1 つだけを受け付ける", () => {
    expect(parsePrNumber(["1241"])).toBe(1241);
  });

  it.each([[[]], [["0"]], [["-1"]], [["12a"]], [["#12"]], [["1", "2"]]])(
    "%j は受け付けない",
    (args) => {
      expect(parsePrNumber(args)).toBeNull();
    }
  );
});

describe("assertTrusted", () => {
  const pr = {
    title: "t",
    state: "OPEN",
    headRefOid: "0".repeat(40),
    isCrossRepository: false,
  };

  it("このリポジトリのブランチからの PR は通す", () => {
    expect(() => assertTrusted(1, pr)).not.toThrow();
  });

  it("fork からの PR は断る", () => {
    expect(() => assertTrusted(1, { ...pr, isCrossRepository: true })).toThrow(
      "fork"
    );
  });
});

describe("demoVars", () => {
  const assigned = (vars: string, key: string) =>
    vars.split("\n").filter((line) => line.startsWith(`${key}=`));

  it("いまの見本を、偽 GitHub に繋ぐ組へ切り替える", () => {
    const vars = demoVars(EXAMPLE);
    expect(assigned(vars, "GITHUB_TEST_ORIGIN")).toEqual([
      'GITHUB_TEST_ORIGIN="http://localhost:8789"',
    ]);
    expect(assigned(vars, "GITHUB_CLIENT_ID")).toEqual([
      'GITHUB_CLIENT_ID="dev-client-id"',
    ]);
    expect(assigned(vars, "GITHUB_CLIENT_SECRET")).toEqual([
      'GITHUB_CLIENT_SECRET="dev-client-secret"',
    ]);
  });

  it("ほかの変数はそのまま残す", () => {
    expect(assigned(demoVars(EXAMPLE), "PUBLIC_PREVIEW_ORIGIN")).toEqual(
      assigned(EXAMPLE, "PUBLIC_PREVIEW_ORIGIN")
    );
  });

  it("デモモードの行が見本に無ければ投げる (本物の GitHub へ向けない)", () => {
    const broken = EXAMPLE.replace(/^# GITHUB_TEST_ORIGIN=.*$/m, "");
    expect(() => demoVars(broken)).toThrow("GITHUB_TEST_ORIGIN");
  });
});

describe("busyPorts", () => {
  it.each(["127.0.0.1", "::1"])(
    "%s で待ち受けているポートを挙げる",
    async (host) => {
      const server = createServer();
      await new Promise<void>((done) => server.listen(0, host, done));
      const { port } = server.address() as AddressInfo;
      try {
        expect(await busyPorts([port])).toEqual([port]);
      } finally {
        await new Promise((done) => server.close(done));
      }
      expect(await busyPorts([port])).toEqual([]);
    }
  );
});

describe("確認用の worktree", () => {
  let repo: string;
  let dir: string;
  let first: string;
  let second: string;

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        // 利用者の設定 (コミットの署名など) に結果を左右されない。
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
      }
    ).trim();

  const commit = (content: string): string => {
    writeFileSync(join(repo, "a.txt"), content);
    git(repo, "add", ".");
    git(repo, "commit", "-m", content);
    return git(repo, "rev-parse", "HEAD");
  };

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "p5stage-review-")));
    git(repo, "init", "-b", "main");
    first = commit("1");
    second = commit("2");
    dir = reviewDir(repo);
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("本体の下に、掃除されないようロックして作る", () => {
    prepareWorktree(repo, dir, first);
    expect(dir).toBe(join(repo, ".claude/worktrees/review"));
    expect(git(dir, "rev-parse", "HEAD")).toBe(first);
    expect(git(repo, "worktree", "list", "--porcelain")).toMatch(/^locked/m);
  });

  it("ほかの worktree から打っても同じ場所になる", () => {
    const other = join(repo, "other");
    git(repo, "worktree", "add", "--detach", other);
    expect(reviewDir(other)).toBe(dir);
  });

  it("使い回して別の版に切り替える", () => {
    prepareWorktree(repo, dir, first);
    prepareWorktree(repo, dir, second);
    expect(git(dir, "rev-parse", "HEAD")).toBe(second);
  });

  it("ディレクトリだけ消えていても作り直す", () => {
    prepareWorktree(repo, dir, first);
    rmSync(dir, { recursive: true });
    prepareWorktree(repo, dir, second);
    expect(git(dir, "rev-parse", "HEAD")).toBe(second);
  });

  it.each(["a.txt", "new.txt"])(
    "%s に変更が残っていれば、触らずに止まる",
    (name) => {
      prepareWorktree(repo, dir, first);
      writeFileSync(join(dir, name), "書きかけ");
      expect(() => prepareWorktree(repo, dir, second)).toThrow(name);
      expect(git(dir, "rev-parse", "HEAD")).toBe(first);
      expect(readFileSync(join(dir, name), "utf8")).toBe("書きかけ");
    }
  );

  it("worktree でないディレクトリなら止まり、本体の HEAD を動かさない", () => {
    mkdirSync(dir, { recursive: true });
    expect(() => prepareWorktree(repo, dir, first)).toThrow("worktree");
    expect(git(repo, "rev-parse", "HEAD")).toBe(second);
  });
});

describe("needsInstall", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "p5stage-review-lock-"));
    writeFileSync(join(dir, "package-lock.json"), "a");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("入れた記録が無ければ入れる", () => {
    expect(needsInstall(dir)).toBe(true);
  });

  it("記録と lock が同じなら入れず、変われば入れる", () => {
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(
      join(dir, "node_modules/.review-lock"),
      // sha256("a")
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb\n"
    );
    expect(needsInstall(dir)).toBe(false);
    writeFileSync(join(dir, "package-lock.json"), "b");
    expect(needsInstall(dir)).toBe(true);
    expect(existsSync(join(dir, "node_modules"))).toBe(true);
  });
});
