/**
 * `check-doc-refs.sh` の共通指示まわりの検査 (#793)。
 *
 * 見るのは 2 つ — **AGENTS.md が挙げる npm script も実在を確かめる**ことと、
 * **CLAUDE.md が AGENTS.md を取り込まなくなったら止める**こと。前者が抜けると、
 * 共通指示の正本に書いたコマンドが検査から漏れる。後者が抜けると、Claude Code だけが
 * 共通指示を読まなくなっても誰も気付かない。
 *
 * 本物のリポジトリは使わない。一時ディレクトリに最小の構成 (git の索引に載せた Markdown と
 * package.json) を作り、スクリプトを `scripts/` に写して走らせる。スクリプトは自分の置き場の
 * 1 つ上をリポジトリ直下として扱う。
 */

import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../check-doc-refs.sh", import.meta.url));

const CLAUDE_MD = [
  "# 例 (Claude Code)",
  "",
  "@AGENTS.md",
  "",
  "## Claude Code 固有",
  "",
].join("\n");

/** 正常な構成。各テストは必要なファイルだけを上書き・削除してから走らせる。 */
const BASE_FILES: Record<string, string> = {
  "package.json": JSON.stringify({
    scripts: { lint: "eslint .", test: "vitest run" },
  }),
  "AGENTS.md": "# 例\n\n検証は `npm run lint`。\n",
  "CLAUDE.md": CLAUDE_MD,
  "README.md": "# 例\n\n方針は ADR 0001。\n",
  "CONTRIBUTING.md": "# 貢献\n",
  "docs/development.md":
    "# 開発ガイド\n\n| `npm run lint` | lint |\n| `npm test` | test |\n",
  "docs/decisions/0001-example.md": "# 0001 例\n",
};

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "check-doc-refs-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** `overrides` で上書きした構成を作る。値が null のファイルは置かない。 */
const setUp = async (
  overrides: Record<string, string | null> = {}
): Promise<void> => {
  const files = { ...BASE_FILES, ...overrides };
  for (const [path, content] of Object.entries(files)) {
    if (content === null) continue;
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  await mkdir(join(dir, "scripts"), { recursive: true });
  await copyFile(SCRIPT, join(dir, "scripts/check-doc-refs.sh"));
  // ADR 参照の検査は git の索引に載った Markdown を読むので、索引に載せる (コミットは要らない)
  for (const args of [
    ["init", "-q"],
    ["add", "."],
  ]) {
    const result = spawnSync("git", args, { cwd: dir });
    if (result.status !== 0)
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
};

const run = (): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn("bash", [join(dir, "scripts/check-doc-refs.sh")], {
      cwd: dir,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });

describe("check-doc-refs.sh", () => {
  it("正常な構成なら通る", async () => {
    await setUp();
    const { code, stdout, stderr } = await run();
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain("OK: CLAUDE.md が AGENTS.md を取り込んでいる");
  });

  it("AGENTS.md が架空の npm script を挙げたら、その位置を示して落ちる", async () => {
    await setUp({
      "AGENTS.md":
        "# 例\n\n検証は `npm run lint`。\n\n手直しは `npm run no-such-script`。\n",
    });
    const { code, stderr } = await run();
    expect(code).toBe(1);
    expect(stderr).toContain(
      "NG: AGENTS.md:5 が npm run no-such-script を挙げている"
    );
  });

  it("従来の対象 (docs/development.md) の架空の npm script も引き続き落とす", async () => {
    await setUp({
      "docs/development.md":
        "# 開発ガイド\n\n| `npm run lint` | lint |\n| `npm test` | test |\n| `npm run ghost` | 無い |\n",
    });
    const { code, stderr } = await run();
    expect(code).toBe(1);
    expect(stderr).toContain(
      "NG: docs/development.md:5 が npm run ghost を挙げている"
    );
  });

  // 一覧をパイプで `grep -q` に渡すと、grep が見つけて先に終わったとき、書き手が SIGPIPE で落ちて
  // 「無い」と読まれる (#1191)。ふだんは負荷の高いときだけ起きるので、一覧をパイプの容量 (64 KiB)
  // より大きくして、必ず起きる形で確かめる。
  it("一覧が大きくても、実在する npm script を「無い」と言わない", async () => {
    const names = [
      "lint",
      ...Array.from(
        { length: 100 },
        (_, i) => `script-${String(i)}-${"x".repeat(1000)}`
      ),
    ];
    await setUp({
      "package.json": JSON.stringify({
        scripts: Object.fromEntries(names.map((name) => [name, "true"])),
      }),
      "docs/development.md":
        "# 開発ガイド\n\n" +
        names.map((name) => `| \`npm run ${name}\` | 例 |\n`).join(""),
    });
    const { code, stdout, stderr } = await run();
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain(
      "OK: npm script 101 件すべて開発ガイドに載っている"
    );
  });

  it("CLAUDE.md から @AGENTS.md の行が消えたら落ちる", async () => {
    await setUp({
      "CLAUDE.md": "# 例 (Claude Code)\n\n共通の指示は AGENTS.md にある。\n",
    });
    const { code, stderr } = await run();
    expect(code).toBe(1);
    expect(stderr).toContain("NG: CLAUDE.md が AGENTS.md を取り込んでいない");
  });

  it("@AGENTS.md がコードブロックの中にしか無ければ取り込みとみなさない", async () => {
    await setUp({
      "CLAUDE.md": "# 例 (Claude Code)\n\n```markdown\n@AGENTS.md\n```\n",
    });
    const { code, stderr } = await run();
    expect(code).toBe(1);
    expect(stderr).toContain("NG: CLAUDE.md が AGENTS.md を取り込んでいない");
  });

  it("AGENTS.md が無ければ、置き場を示して落ちる (残りの検査は最後まで回す)", async () => {
    await setUp({ "AGENTS.md": null });
    const { code, stdout, stderr } = await run();
    expect(code).toBe(1);
    expect(stderr).toContain("NG: AGENTS.md が無い");
    expect(stdout).toContain("OK: npm script 2 件すべて開発ガイドに載っている");
  });

  it("CLAUDE.md が無ければ落ちる", async () => {
    await setUp({ "CLAUDE.md": null });
    const { code, stderr } = await run();
    expect(code).toBe(1);
    expect(stderr).toContain("NG: CLAUDE.md が無い");
  });
});
