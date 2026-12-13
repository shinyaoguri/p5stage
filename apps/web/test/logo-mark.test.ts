/**
 * ロゴの印の正本と、タブのアイコン用の写しが揃っていること (ADR 0080、#545)。
 *
 * ページの中の印は `components/LogoMark.astro` がトークンで塗る (明るい面では濃いティールに
 * なり、隣の「p5」の文字と同じ色になる)。タブのアイコン `public/favicon.svg` はページの明暗を
 * 受け取れないので、暗い面の値で塗った写しを置く。見るのは、2 つの形 (要素・並び・寸法) が
 * 同じこと、写しの色が正本の塗りのトークンの暗い面の値であること、ページの中の印が
 * 写しを `<img>` で読む形に戻っていないこと。
 *
 * ライブ中のエディタのタブのアイコン `public/favicon-live.svg` (#556) も同じ形の写しで、
 * タイルだけを暗い面の `--live` で塗る。
 *
 * どの写しもブラウザが画像として読めること (#863)。XML はコメントの中に `--` を許さず、
 * 破れた SVG はタブのアイコンに採られない (Chromium も WebKit も黙って通常の印のまま)。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

const logoMark = read("../src/components/LogoMark.astro");
const favicon = read("../public/favicon.svg");
const liveFavicon = read("../public/favicon-live.svg");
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

/** `:root` (暗い面) で宣言された値。 */
function darkToken(name: string): string | undefined {
  const darkBlock = tokensCss.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  return darkBlock.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
}

/** 正本の CSS で、その class を塗るトークンの名前。 */
function fillTokenOf(className: string): string | undefined {
  return logoMark.match(
    new RegExp(`\\.${className}\\s*\\{\\s*fill:\\s*var\\(--([\\w-]+)\\);`)
  )?.[1];
}

describe("ロゴの印", () => {
  const source = shapesOf(logoMark);
  const copy = shapesOf(favicon);

  it("正本とタブのアイコンの形が同じ", () => {
    expect(source.length).toBeGreaterThan(0);
    expect(copy.map(({ tag, geometry }) => ({ tag, geometry }))).toEqual(
      source.map(({ tag, geometry }) => ({ tag, geometry }))
    );
    expect(favicon).toMatch(/viewBox="0 0 32 32"/);
    expect(logoMark).toMatch(/viewBox="0 0 32 32"/);
  });

  it("正本は色をじかに書かず、どの図形もトークンで塗る", () => {
    for (const shape of source) {
      expect(shape.fill).toBeUndefined();
      expect(shape.className).toBeDefined();
      expect(fillTokenOf(shape.className ?? "")).toBeDefined();
    }
  });

  it("タブのアイコンの色は、正本の塗りのトークンの暗い面の値", () => {
    source.forEach((shape, i) => {
      const token = fillTokenOf(shape.className ?? "") ?? "";
      const value = darkToken(token);
      expect(value, `--${token}`).toBeDefined();
      expect(copy[i]?.fill?.toLowerCase()).toBe(value?.toLowerCase());
    });
  });

  it("主色は明暗で変わるトークンで塗る (明るい面で「p5」の文字と揃う)", () => {
    expect(fillTokenOf("logo-mark-tile")).toBe("accent");
  });

  it("ライブ中のタブのアイコンは同じ形で、タイルだけをライブの色で塗る", () => {
    const live = shapesOf(liveFavicon);
    expect(live.map(({ tag, geometry }) => ({ tag, geometry }))).toEqual(
      source.map(({ tag, geometry }) => ({ tag, geometry }))
    );
    expect(liveFavicon).toMatch(/viewBox="0 0 32 32"/);
    source.forEach((shape, i) => {
      const expected =
        shape.className === "logo-mark-tile"
          ? darkToken("live")
          : copy[i]?.fill;
      expect(expected, shape.className).toBeDefined();
      expect(live[i]?.fill?.toLowerCase()).toBe(expected?.toLowerCase());
    });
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
          // タブのアイコンの <link rel="icon"> だけは写しを読む
          const uses = text
            .split("\n")
            .filter((line) => line.includes(`"/favicon.svg"`))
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
