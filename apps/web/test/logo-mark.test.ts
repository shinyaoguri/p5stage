/**
 * ロゴの印の正本と、タブのアイコン用の写しが揃っていること (ADR 0080、#545)。
 *
 * ページの中の印は LogoMark.astro がトークンで塗る。通常とライブ、明暗それぞれの
 * 写しの形と色を正本と突き合わせる (#556・#969)。
 *
 * どの写しもブラウザが画像として読めること (#863)。XML はコメントの中に `--` を許さず、
 * 破れた SVG はタブのアイコンに採られない (Chromium も WebKit も黙って通常の印のまま)。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, expect, it } from "vitest";

import { readDesignTokens } from "../src/lib/ui/design-tokens";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const logoMark = read("../src/components/LogoMark.astro");
const tokensCss = read("../src/styles/tokens.css");

interface Shape {
  tag: string;
  /** 形を決める属性 (塗り・class を除く)。 */
  geometry: Record<string, string>;
  fill?: string;
  className?: string;
}

/** SVG の中の図形の要素を、出てくる順に取り出す。 */
function shapesOf(markup: string): Shape[] {
  const svg = markup.slice(markup.indexOf("<svg"));
  return [...svg.matchAll(/<(rect|path|circle)\b([^>]*?)\/?>/g)].map(
    ([, tag = "", attrs = ""]) => {
      const geometry: Record<string, string> = {};
      let fill: string | undefined;
      let className: string | undefined;
      for (const [, name = "", value = ""] of attrs.matchAll(
        /([\w-]+)="([^"]*)"/g
      )) {
        if (name === "fill") fill = value;
        else if (name === "class") className = value;
        else geometry[name] = value;
      }
      return { tag, geometry, fill, className };
    }
  );
}

/** 正本の CSS で、その class を塗るトークンの名前。 */
function fillTokenOf(className: string): string | undefined {
  return logoMark.match(
    new RegExp(`\\.${className}\\s*\\{\\s*fill:\\s*var\\(--([\\w-]+)\\);`)
  )?.[1];
}

describe("ロゴの印", () => {
  const source = shapesOf(logoMark);
  const tokens = readDesignTokens(tokensCss);

  it.each([
    { file: "favicon.svg", light: false, live: false },
    { file: "favicon-light.svg", light: true, live: false },
    { file: "favicon-live.svg", light: false, live: true },
    { file: "favicon-live-light.svg", light: true, live: true },
  ])(
    "$file は正本と同じ形で、明暗とライブ状態に合う色になる",
    ({ file, light, live }) => {
      const svg = read(`../public/${file}`);
      const copy = shapesOf(svg);
      expect(source.length).toBeGreaterThan(0);
      expect(copy.map(({ tag, geometry }) => ({ tag, geometry }))).toEqual(
        source.map(({ tag, geometry }) => ({ tag, geometry }))
      );
      expect(svg).toMatch(/viewBox="0 0 32 32"/);
      expect(logoMark).toMatch(/viewBox="0 0 32 32"/);
      source.forEach((shape, i) => {
        const name =
          live && shape.className === "logo-mark-tile"
            ? "live"
            : fillTokenOf(shape.className ?? "");
        const token = tokens.find((t) => t.name === name);
        assert.isDefined(token, name);
        const color = light ? (token.light ?? token.value) : token.value;
        expect(copy[i]?.fill?.toLowerCase()).toBe(color.toLowerCase());
      });
    }
  );

  it("正本は色をじかに書かず、どの図形もトークンで塗る", () => {
    for (const shape of source) {
      expect(shape.fill).toBeUndefined();
      expect(shape.className).toBeDefined();
      expect(fillTokenOf(shape.className ?? "")).toBeDefined();
    }
  });

  it("主色は明暗で変わるトークンで塗る (明るい面で「p5」の文字と揃う)", () => {
    expect(fillTokenOf("logo-mark-tile")).toBe("accent");
  });

  it("ページの中の印は favicon を画像で読まない", () => {
    const srcDir = fileURLToPath(new URL("../src", import.meta.url));
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(astro|ts)$/.test(name)) {
          const text = readFileSync(path, "utf8");
          // タブの初期値と差し替え先だけが写しを読む。
          if (path === join(srcDir, "scripts/ui/live-favicon.ts")) continue;
          const uses = text
            .split("\n")
            .filter((line) =>
              /["']\/favicon(?:-live)?(?:-light)?\.svg["']/.test(line)
            )
            .filter((line) => !/rel="icon"/.test(line));
          if (uses.length > 0) offenders.push(path);
        }
      }
    };
    walk(srcDir);
    expect(offenders).toEqual([]);
  });
});

describe("public の SVG", () => {
  const publicDir = fileURLToPath(new URL("../public", import.meta.url));
  const svgFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return svgFiles(path);
      return name.endsWith(".svg") ? [path] : [];
    });

  it("コメントが XML の規則を守る (中に -- を書かず、- で終えない)", () => {
    const files = svgFiles(publicDir);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, "utf8");
      const name = relative(publicDir, path);
      const opened = text.split("<!--").length - 1;
      const comments = [...text.matchAll(/<!--([\s\S]*?)-->/g)].map(
        ([, body = ""]) => body
      );
      if (comments.length !== opened) offenders.push(`${name}: 閉じていない`);
      for (const body of comments) {
        if (body.includes("--") || body.endsWith("-")) {
          offenders.push(`${name}: ${body.trim().slice(0, 40)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
