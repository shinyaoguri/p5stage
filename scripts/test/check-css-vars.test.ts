/**
 * `check-css-vars.mjs` の判定。
 *
 * 一時ディレクトリに `apps/web/src` の形 (ページ・レイアウト・部品・CSS・スクリプト) だけを作り、
 * スクリプトをそこへ向けて走らせて、終了コードと出力を見る。
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error -- JS のスクリプト (型定義を持たない)。
import * as checker from "../check-css-vars.mjs";

const stripComments: (source: string, script: boolean) => string =
  checker.stripComments;

const SCRIPT = fileURLToPath(new URL("../check-css-vars.mjs", import.meta.url));
const SRC = "apps/web/src";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "check-css-vars-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** `apps/web/src` からの相対パス → 中身 を置く。 */
async function place(files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, SRC, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

function run() {
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** 2 つのレイアウト。`SiteLayout` は `BaseLayout` の上に `--gutter` を足す (#956 の形)。 */
const LAYOUTS = {
  "styles/tokens.css": ":root {\n  --unit: 8px;\n}\n",
  "layouts/BaseLayout.astro": [
    "---",
    'import "../styles/tokens.css";',
    "---",
    "<html><body><slot /></body></html>",
  ].join("\n"),
  "layouts/SiteLayout.astro": [
    "---",
    'import BaseLayout from "./BaseLayout.astro";',
    "---",
    "<BaseLayout><slot /></BaseLayout>",
    "<style is:global>",
    "  :root {",
    "    --gutter: 1rem;",
    "  }",
    "</style>",
  ].join("\n"),
};

/** `layout` の下で `css` を当てるページ。`css` は 6 行目に来る。 */
function page(layout: "BaseLayout" | "SiteLayout", css: string) {
  return [
    "---",
    `import Layout from "../layouts/${layout}.astro";`,
    "---",
    "<Layout><main class='m'></main></Layout>",
    "<style>",
    `  .m { ${css} }`,
    "</style>",
  ].join("\n");
}

describe("check-css-vars", () => {
  it("辿れるところに定義があれば成功する", async () => {
    await place({
      ...LAYOUTS,
      "pages/a.astro": page("BaseLayout", "margin: var(--unit);"),
      "pages/b.astro": page("SiteLayout", "padding: 0 var(--gutter);"),
    });
    const { status, out } = run();
    expect(out).toContain("OK:");
    expect(status).toBe(0);
  });

  it("別のレイアウトにしか定義の無い変数を使うページを、行とページの名前つきで挙げる (#956)", async () => {
    await place({
      ...LAYOUTS,
      "pages/cast.astro": page("BaseLayout", "padding: 0 var(--gutter);"),
      "pages/site.astro": page("SiteLayout", "padding: 0 var(--gutter);"),
    });
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain(
      `NG: ${SRC}/pages/cast.astro:6 の var(--gutter) は、定義の無いページで使われる`
    );
    expect(out).not.toContain(`${SRC}/pages/site.astro`);
  });

  it("部品を共有するページのうち、定義が届かないページだけを挙げる", async () => {
    await place({
      ...LAYOUTS,
      "components/Footer.astro":
        "<footer class='f'></footer>\n<style>\n  .f { padding: var(--gutter); }\n</style>\n",
      "pages/a.astro": [
        "---",
        'import Layout from "../layouts/BaseLayout.astro";',
        'import Footer from "../components/Footer.astro";',
        "---",
        "<Layout><Footer /></Layout>",
      ].join("\n"),
      "pages/b.astro": [
        "---",
        'import Layout from "../layouts/SiteLayout.astro";',
        'import Footer from "../components/Footer.astro";',
        "---",
        "<Layout><Footer /></Layout>",
      ].join("\n"),
    });
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain(`${SRC}/components/Footer.astro:3 の var(--gutter)`);
    expect(out).toContain(`    ${SRC}/pages/a.astro`);
    expect(out).not.toContain(`${SRC}/pages/b.astro`);
  });

  it("フォールバックのある var() は定義が無くても通す", async () => {
    await place({
      ...LAYOUTS,
      "pages/a.astro": page(
        "BaseLayout",
        "padding: var(--gutter, 1rem); font-family: var( --ui , inherit);"
      ),
    });
    expect(run().status).toBe(0);
  });

  it("フォールバックの中の var() に定義が無ければ挙げる", async () => {
    await place({
      ...LAYOUTS,
      "pages/a.astro": page("BaseLayout", "padding: var(--a, var(--gutter));"),
    });
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("var(--gutter)");
    expect(out).not.toContain("var(--a)");
  });

  it("スクリプトの setProperty・テンプレートの style 属性・@property も定義とみなす", async () => {
    await place({
      ...LAYOUTS,
      "scripts/ui/size.ts":
        'export function size(el: HTMLElement) {\n  el.style.setProperty("--from-js", "1px");\n}\n',
      "scripts/ui/entry.ts":
        'import { size } from "./size";\nsize(document.body);\n',
      "styles/registered.css":
        "@property --registered {\n  syntax: '<length>';\n  inherits: true;\n  initial-value: 0px;\n}\n",
      "pages/a.astro": [
        "---",
        'import Layout from "../layouts/BaseLayout.astro";',
        'import "../styles/registered.css";',
        "---",
        "<Layout><main class='m' style='--inline: 2px'></main></Layout>",
        "<style>",
        "  .m { margin: var(--from-js) var(--inline) var(--registered); }",
        "</style>",
        "<script>",
        '  import "../scripts/ui/entry";',
        "</script>",
      ].join("\n"),
    });
    expect(run().status).toBe(0);
  });

  it("CSS の @import と import.meta.glob の先も辿る", async () => {
    await place({
      ...LAYOUTS,
      "styles/base.css": '@import "./deep.css";\n',
      "styles/deep.css": ":root {\n  --deep: 1px;\n}\n",
      "components/trials/one.astro":
        "<div class='t'></div>\n<style>\n  .t { margin: var(--deep) var(--missing); }\n</style>\n",
      "pages/a.astro": [
        "---",
        'import Layout from "../layouts/BaseLayout.astro";',
        'import "../styles/base.css";',
        'const trials = import.meta.glob("../components/trials/*.astro", { eager: true });',
        "---",
        "<Layout />",
      ].join("\n"),
    });
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain(
      `${SRC}/components/trials/one.astro:3 の var(--missing)`
    );
    expect(out).not.toContain("var(--deep)");
  });

  it("クエリ付きの import (?raw) は CSS として当てていないので辿らない", async () => {
    await place({
      ...LAYOUTS,
      "styles/listed.css": ":root {\n  --listed: 1px;\n}\n",
      "pages/a.astro": [
        "---",
        'import Layout from "../layouts/BaseLayout.astro";',
        'import listed from "../styles/listed.css?raw";',
        "---",
        "<Layout />",
        "<style>",
        "  .m { margin: var(--listed); }",
        "</style>",
      ].join("\n"),
    });
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain("var(--listed)");
  });

  it("注釈の中の var() と定義は数えない", async () => {
    await place({
      ...LAYOUTS,
      "pages/a.astro": [
        "---",
        "/** 見本は `var(--name)` で塗る */",
        'import Layout from "../layouts/BaseLayout.astro";',
        "---",
        "<!-- var(--html-comment) -->",
        "<Layout />",
        "<style>",
        "  /* --commented: 1px; */",
        "  .m { margin: var(--commented); }",
        "</style>",
      ].join("\n"),
    });
    const { status, out } = run();
    expect(status).toBe(1);
    expect(out).toContain(`${SRC}/pages/a.astro:9 の var(--commented)`);
    expect(out).not.toContain("var(--name)");
    expect(out).not.toContain("var(--html-comment)");
  });

  it("ページの外のファイルは、どのページからも辿れなければ見ない", async () => {
    await place({
      ...LAYOUTS,
      "components/Unused.astro":
        "<div class='u'></div>\n<style>\n  .u { margin: var(--nowhere); }\n</style>\n",
      "pages/a.astro": page("BaseLayout", "margin: var(--unit);"),
    });
    expect(run().status).toBe(0);
  });

  it("現在のリポジトリは通る", () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
    expect(r.stdout + r.stderr).toContain("OK:");
    expect(r.status).toBe(0);
  });
});

describe("stripComments", () => {
  it("行番号を保ったまま注釈を空白にする", () => {
    const out = stripComments("a /* x\ny */ b", false);
    expect(out.split("\n")).toHaveLength(2);
    expect(out).not.toContain("x");
    expect(out).toContain("b");
  });

  it("URL や url(//…) の // は行注釈とみなさない", () => {
    const source =
      'const u = "https://example.com/a"; // 注釈\nurl(//cdn.example.com/x)';
    const out = stripComments(source, true);
    expect(out).toContain("https://example.com/a");
    expect(out).toContain("url(//cdn.example.com/x)");
    expect(out).not.toContain("注釈");
  });
});
