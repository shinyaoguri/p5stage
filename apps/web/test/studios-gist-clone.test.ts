/**
 * Gist をまとめてクローンするシェルスクリプトの組み立て (#446 / ADR 0087)。
 *
 * コレクション名・作品の題は人が自由に付けた値で、login と Gist ID も D1 の値をそのまま
 * 信じない。シェルのクォートとパスの安全 (`..`・`/`・制御文字) をここで縛る。文字列の形を
 * 見るだけでなく、**偽の `git` を PATH に置いて実際に sh で流し**、引数がそのまま届くこと・
 * ルートの外に出ないこと・余計なコマンドが走らないことを確かめる。
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  PATH_SEGMENT_MAX_LENGTH,
  buildGistCloneScript,
  gistCloneFileName,
  gistCloneRoot,
  planGistClones,
  safePathSegment,
  shellQuote,
  type GistCloneTarget,
} from "../src/lib/studios/gist-clone";

const GIST_A = "0123456789abcdef0123456789abcdef";
const GIST_B = "fedcba9876543210fedc";
const STUDIO_ID = "Studio_ID-012345";

function target(overrides: Partial<GistCloneTarget>): GistCloneTarget {
  return {
    collectionId: "c1",
    collectionTitle: "第 1 回",
    collectionPosition: 0,
    userId: 10,
    login: "alice",
    sketchId: "SketchAAAAAAAAAA",
    sketchTitle: "作品",
    gistId: GIST_A,
    addedAt: 1,
    pending: false,
    ...overrides,
  };
}

/** 偽の git を PATH の先頭に置いた環境。HOME も使い捨ての場所にする。 */
function shellEnv(bin: string, home: string): NodeJS.ProcessEnv {
  return { ...process.env, PATH: `${bin}:/usr/bin:/bin`, HOME: home };
}

describe("shellQuote", () => {
  it("単一引用符で囲み、中の ' は '\\'' にする", () => {
    expect(shellQuote("abc")).toBe("'abc'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("")).toBe("''");
  });

  it("sh で読むと元の文字列に戻る ($・バッククォート・改行・\\ も展開されない)", () => {
    const values = [
      "it's",
      "$(touch pwned)",
      "`touch pwned`",
      "a\nb; rm -rf /",
      "back\\slash",
      "''''",
      "$HOME ${PATH}",
      "-n",
    ];
    for (const value of values) {
      const out = execFileSync("sh", [
        "-c",
        `printf '%s' ${shellQuote(value)}`,
      ]).toString();
      expect(out).toBe(value);
    }
  });
});

describe("safePathSegment", () => {
  it("区切りと Windows で使えない文字は _ にする", () => {
    expect(safePathSegment('a/b\\c:d*e?f"g<h>i|j', "x")).toBe(
      "a_b_c_d_e_f_g_h_i_j"
    );
  });

  it(". と .. と、. だけの名前は fallback になる", () => {
    expect(safePathSegment(".", "fb")).toBe("fb");
    expect(safePathSegment("..", "fb")).toBe("fb");
    expect(safePathSegment("....", "fb")).toBe("fb");
    expect(safePathSegment("", "fb")).toBe("fb");
    expect(safePathSegment("   ", "fb")).toBe("fb");
  });

  it("../ を含む名前もパスを遡れない", () => {
    const segment = safePathSegment("../../etc/passwd", "fb");
    expect(segment).not.toContain("/");
    expect(segment.startsWith(".")).toBe(false);
    expect(segment).toBe("etc_passwd");
  });

  it("制御文字・改行・双方向の上書き・行区切りを落とす", () => {
    const segment = safePathSegment("a\u0000b\nc\rd\u001be‮f g⁦h\u007f", "fb");
    expect(segment).toBe("a_b_c_d_e_f_g_h");
  });

  it("先頭の - と . を落とす (オプション・隠しファイルに読まれない)", () => {
    expect(safePathSegment("-rf", "fb")).toBe("rf");
    expect(safePathSegment(".hidden", "fb")).toBe("hidden");
  });

  it("日本語はそのまま残し、空白は _ にする", () => {
    expect(safePathSegment("第 1 回 お題", "fb")).toBe("第_1_回_お題");
  });

  it("長い名前は文字数で切る (サロゲートペアを割らない)", () => {
    const long = "😀".repeat(PATH_SEGMENT_MAX_LENGTH + 10);
    const segment = safePathSegment(long, "fb");
    expect(Array.from(segment)).toHaveLength(PATH_SEGMENT_MAX_LENGTH);
    expect(segment).toBe("😀".repeat(PATH_SEGMENT_MAX_LENGTH));
  });
});

describe("planGistClones (ディレクトリの並べ方)", () => {
  const collections = [
    { id: "c1", title: "第 1 回" },
    { id: "c2", title: "第 1 回" },
    { id: "c3", title: "../.." },
  ];

  it("<root>/<番号>-<コレクション>/<login> に並べ、同じ名前のコレクションも番号で分ける", () => {
    const plans = planGistClones({
      studioId: STUDIO_ID,
      collections,
      targets: [
        target({ collectionId: "c2", login: "bob", gistId: GIST_B }),
        target({ collectionId: "c1" }),
        target({ collectionId: "c3", sketchId: "SketchCCCCCCCCCC" }),
      ],
    });
    expect(plans.map((plan) => plan.path)).toEqual([
      `p5stage-studio-${STUDIO_ID}/01-第_1_回/alice`,
      `p5stage-studio-${STUDIO_ID}/02-第_1_回/bob`,
      `p5stage-studio-${STUDIO_ID}/03-collection/alice`,
    ]);
    expect(plans[1]?.cloneUrl).toBe(`https://gist.github.com/${GIST_B}.git`);
  });

  it("同じ人の 2 つ目以降は、出した順に <login>_2・_3", () => {
    const plans = planGistClones({
      studioId: STUDIO_ID,
      collections,
      targets: [
        target({ sketchId: "Sketch3333333333", addedAt: 30 }),
        target({ sketchId: "Sketch1111111111", addedAt: 10 }),
        target({ sketchId: "Sketch2222222222", addedAt: 20 }),
        // ハイフン付きの別人の login と重ならない
        target({ login: "alice-2", userId: 11, sketchId: "SketchXXXXXXXXXX" }),
      ],
    });
    expect(
      plans.map((plan) => [plan.target.sketchId, plan.path.split("/").at(-1)])
    ).toEqual([
      ["Sketch1111111111", "alice"],
      ["Sketch2222222222", "alice_2"],
      ["Sketch3333333333", "alice_3"],
      ["SketchXXXXXXXXXX", "alice-2"],
    ]);
  });

  it("番号の桁はコレクションの数に合わせる", () => {
    const many = Array.from({ length: 120 }, (_, index) => ({
      id: `c${index + 1}`,
      title: "回",
    }));
    const [plan] = planGistClones({
      studioId: STUDIO_ID,
      collections: many,
      targets: [target({ collectionId: "c7" })],
    });
    expect(plan?.path).toBe(`p5stage-studio-${STUDIO_ID}/007-回/alice`);
  });

  it("Gist ID の形でない行と、知らないコレクションの行は入れない", () => {
    const plans = planGistClones({
      studioId: STUDIO_ID,
      collections,
      targets: [
        target({ gistId: "../../evil" }),
        target({ gistId: "abc' ; rm -rf ~ ; '" }),
        target({ gistId: GIST_A, collectionId: "unknown" }),
        target({ gistId: GIST_A.toUpperCase(), login: "carol" }),
      ],
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]?.cloneUrl).toBe(`https://gist.github.com/${GIST_A}.git`);
  });

  it("login の形でなければ利用者 ID で名付ける (実在の login と重ならない)", () => {
    const [plan] = planGistClones({
      studioId: STUDIO_ID,
      collections,
      targets: [target({ login: "../x", userId: 42 })],
    });
    expect(plan?.path.split("/").at(-1)).toBe("user_42");
  });
});

describe("gistCloneFileName / gistCloneRoot", () => {
  it("スタジオ ID だけで組む", () => {
    expect(gistCloneRoot(STUDIO_ID)).toBe(`p5stage-studio-${STUDIO_ID}`);
    expect(gistCloneFileName(STUDIO_ID)).toBe(
      `p5stage-studio-${STUDIO_ID}-clone.sh`
    );
  });

  // id.ts の Base64URL は先頭の `_` `-`・末尾の `_`・連続する `_` を生む (#830)。
  // 汎用の safePathSegment に通すと削られ、ファイル名とディレクトリ名が ID からずれる。
  it.each([
    "_abcdefghijklmno",
    "-abcdefghijklmno",
    "abcdefghijklmno_",
    "abcdefg__hijklmn",
    "__-_____-_______",
  ])("有効な ID %s はそのまま入る", (id) => {
    expect(gistCloneRoot(id)).toBe(`p5stage-studio-${id}`);
    expect(gistCloneFileName(id)).toBe(`p5stage-studio-${id}-clone.sh`);
    const [plan] = planGistClones({
      studioId: id,
      collections: [{ id: "c1", title: "課題" }],
      targets: [target({})],
    });
    expect(plan?.path).toBe(`p5stage-studio-${id}/01-課題/alice`);
  });

  it("ID の形でない値は従来どおり安全な 1 段にする", () => {
    expect(gistCloneRoot("../../etc")).toBe("p5stage-studio-etc");
    expect(gistCloneRoot("a/b")).toBe("p5stage-studio-a_b");
    expect(gistCloneRoot("")).toBe("p5stage-studio-studio");
  });
});

describe("buildGistCloneScript を実際に sh で流す", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  /**
   * 偽の git を PATH に置いて流す。偽の git は受け取った引数を 1 行ずつ記録し、
   * クローン先のディレクトリを作る。戻り値は記録した呼び出しと作業ディレクトリ。
   */
  function run(
    script: string,
    options: { failOn?: string; base?: string } = {}
  ): {
    calls: string[][];
    cwd: string;
    base: string;
    status: number;
    stderr: string;
  } {
    const base = options.base ?? mkdtempSync(join(tmpdir(), "gist-clone-"));
    const bin = join(base, "bin");
    const cwd = join(base, "work");
    const log = join(base, "calls.log");
    if (options.base === undefined) {
      dirs.push(base);
      mkdirSync(bin);
      mkdirSync(cwd);
      writeFileSync(
        join(bin, "git"),
        [
          "#!/bin/sh",
          // 引数を NUL で区切って記録する (改行を含む値もそのまま比べられるように)。
          `for arg in "$@"; do printf '%s\\0' "$arg" >> '${log}'; done`,
          `printf '\\n' >> '${log}'`,
          // `git -C <dir> config --get remote.origin.url` はクローンの時に残した URL を返す。
          'if [ "$1" = "-C" ]; then',
          "  dir=$2; shift 2",
          '  case "$1" in config) cat "$dir/.origin" 2>/dev/null || exit 1;; esac',
          "  exit 0",
          "fi",
          // `git clone --quiet -- <url> <dir>`: クローン先を作り、URL を残す。
          'for last in "$@"; do :; done',
          options.failOn === undefined
            ? ""
            : `case "$last" in *'${options.failOn}'*) exit 128;; esac`,
          'mkdir -p -- "$last"',
          'printf \'%s\' "$4" > "$last/.origin"',
        ].join("\n")
      );
      chmodSync(join(bin, "git"), 0o755);
    }
    const file = join(cwd, "clone.sh");
    writeFileSync(file, script);
    if (existsSync(log)) rmSync(log);

    // 成功したときの stderr (未同期の知らせ — #1015) も見るので spawnSync で流す。
    const result = spawnSync("sh", [file], {
      cwd,
      env: shellEnv(bin, base),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const status = result.status ?? -1;
    const stderr = result.stderr.toString();

    const calls = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => line.split("\0").filter((arg) => arg !== ""))
      : [];
    return { calls, cwd, base, status, stderr };
  }

  const nasty = "'$(touch PWNED)`touch PWNED2`\n; touch PWNED3 #/../..";

  it("悪意のある名前でも、引数はそのまま届き、ルートの外に何も作らない", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: `スタジオ\n; touch PWNED4`,
      collections: [
        { id: "c1", title: nasty },
        { id: "c2", title: ".." },
      ],
      targets: [
        target({ collectionId: "c1", sketchTitle: `題\n touch PWNED5` }),
        target({ collectionId: "c2", login: "bob", userId: 2, gistId: GIST_B }),
      ],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    const { calls, cwd, status } = run(script);
    expect(status).toBe(0);

    const plans = planGistClones({
      studioId: STUDIO_ID,
      collections: [
        { id: "c1", title: nasty },
        { id: "c2", title: ".." },
      ],
      targets: [
        target({ collectionId: "c1" }),
        target({ collectionId: "c2", login: "bob", userId: 2, gistId: GIST_B }),
      ],
    });
    expect(calls).toEqual(
      plans.map((plan) => ["clone", "--quiet", "--", plan.cloneUrl, plan.path])
    );

    // 作業ディレクトリにはスクリプトとルートだけ。注入されたコマンドは何も作っていない。
    expect(readdirSync(cwd).sort()).toEqual(
      ["clone.sh", gistCloneRoot(STUDIO_ID)].sort()
    );
    const root = resolve(cwd, gistCloneRoot(STUDIO_ID));
    for (const plan of plans) {
      const absolute = resolve(cwd, plan.path);
      expect(absolute.startsWith(root + sep)).toBe(true);
      expect(relative(root, absolute).split(sep)).toHaveLength(2);
      expect(existsSync(absolute)).toBe(true);
    }
  });

  it("コメントは 1 行に収まり、改行で抜け出せない", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "a\nrm -rf ~",
      collections: [{ id: "c1", title: "x" }],
      targets: [target({ sketchTitle: "b\r\nrm -rf ~ c" })],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    const executable = script
      .split("\n")
      .filter((line) => line.includes("rm -rf"));
    expect(executable.every((line) => line.startsWith("#"))).toBe(true);
    expect(script).toContain("https://p5stage.example/s/SketchAAAAAAAAAA");
  });

  it("流し直すと、同じ Gist のディレクトリは pull で最新の版まで進める", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "s",
      collections: [{ id: "c1", title: "x" }],
      targets: [target({})],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    const first = run(script);
    expect(first.calls).toHaveLength(1);
    const [plan] = planGistClones({
      studioId: STUDIO_ID,
      collections: [{ id: "c1", title: "x" }],
      targets: [target({})],
    });
    const path = plan?.path ?? "";

    const second = run(script, { base: first.base });
    expect(second.status).toBe(0);
    expect(second.calls).toEqual([
      ["-C", path, "config", "--get", "remote.origin.url"],
      ["-C", path, "pull", "--quiet", "--ff-only"],
    ]);
  });

  it("同じ名前に別の作品が入っていれば触らずに知らせ、0 以外で終わる", () => {
    const collections = [{ id: "c1", title: "x" }];
    const first = run(
      buildGistCloneScript({
        studioId: STUDIO_ID,
        studioTitle: "s",
        collections,
        targets: [target({})],
        origin: "https://p5stage.example",
        now: 0,
        locale: "ja",
      })
    );
    expect(first.status).toBe(0);
    // 最初の作品を取り下げた後、2 つ目の作品が同じ <login> の名前に繰り上がる。
    const second = run(
      buildGistCloneScript({
        studioId: STUDIO_ID,
        studioTitle: "s",
        collections,
        targets: [target({ gistId: GIST_B, sketchId: "SketchBBBBBBBBBB" })],
        origin: "https://p5stage.example",
        now: 0,
        locale: "ja",
      }),
      { base: first.base }
    );
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("conflict (another work is already here)");
    expect(second.calls.map((call) => call[2])).toEqual(["config"]);
  });

  it("GitHub が認証を求めても入力を待たない", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "s",
      collections: [],
      targets: [],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    expect(script).toContain("GIT_TERMINAL_PROMPT=0");
    expect(script).toContain("export GIT_TERMINAL_PROMPT");
  });

  it("1 つ失敗しても残りを続け、最後に 0 以外で終わる", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "s",
      collections: [{ id: "c1", title: "x" }],
      targets: [
        target({}),
        target({ login: "bob", userId: 2, gistId: GIST_B }),
      ],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    const { calls, status, stderr } = run(script, { failOn: "alice" });
    expect(calls).toHaveLength(2);
    expect(status).toBe(1);
    expect(stderr).toContain("1 failed");
  });

  it("出した版がまだ Gist に届いていない作品は、見出し・作品の行・実行時に知らせ、失敗に数えない", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "s",
      collections: [{ id: "c1", title: "x" }],
      targets: [
        target({ pending: true }),
        target({ login: "bob", userId: 2, gistId: GIST_B }),
      ],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    expect(script).toContain(
      "# うち 1 件は、出された版がまだ作者の Gist に届いていません"
    );
    // 知らせは alice の行の前にだけ付く。
    const lines = script.split("\n");
    const notice = lines.indexOf(
      "# 出された版はまだ作者の Gist に届いていません。"
    );
    expect(lines[notice + 1]).toContain("/alice'");
    expect(
      lines.filter((line) =>
        line.startsWith("# 出された版はまだ作者の Gist に届いていません")
      )
    ).toHaveLength(1);

    const { calls, status, stderr } = run(script);
    expect(calls).toHaveLength(2);
    expect(status).toBe(0);
    expect(stderr.trim().split("\n")).toEqual([
      `pending (the submitted revision has not reached the Gist yet): ${gistCloneRoot(STUDIO_ID)}/01-x/alice`,
    ]);
  });

  it("届いていない作品が無ければ、見出しにも stderr にも何も足さない", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "s",
      collections: [{ id: "c1", title: "x" }],
      targets: [target({})],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    expect(script).not.toContain("届いていません");
    const { status, stderr } = run(script);
    expect(status).toBe(0);
    expect(stderr).toBe("");
  });

  it("英語で頼めば、コメントも英語にする。題は改行を落として 1 行に収める", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "Night\necho injected",
      collections: [{ id: "c1", title: "x" }],
      targets: [target({ sketchTitle: "Slow circles", pending: true })],
      origin: "https://p5stage.example",
      now: 0,
      locale: "en",
    });
    expect(script).toContain("submitted to “Night echo injected” on p5stage.");
    expect(script).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
    expect(script).not.toMatch(/^echo/m);
    expect(run(script).status).toBe(0);
  });

  it("対象が 0 件でも正しく終わる", () => {
    const script = buildGistCloneScript({
      studioId: STUDIO_ID,
      studioTitle: "s",
      collections: [],
      targets: [],
      origin: "https://p5stage.example",
      now: 0,
      locale: "ja",
    });
    const { calls, status } = run(script);
    expect(calls).toEqual([]);
    expect(status).toBe(0);
  });
});
