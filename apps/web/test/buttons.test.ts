/**
 * サイトのボタンを 1 系統にそろえたこと (#414、ADR 0064)。
 *
 * それまでの系統 (`studio-button`・`.site-create` / `.site-login`・`.sketch-action`) は
 * `styles/button.css` の `.button` 系に寄せた。見るのは、古い系統が戻ってこないことと、
 * ボタンの見た目が直書きの色や角丸を持たず、トークンだけから引かれていること。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(astro|ts|css)$/.test(name) ? [path] : [];
  });
}

const read = (relative: string) => readFileSync(join(SRC, relative), "utf8");

/** コメントを除いた中身。経緯の説明に古い名前が出てくるのは構わない。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("ボタンの系統", () => {
  it.each(["studio-button", "site-create", "site-login", "sketch-action"])(
    "寄せた古い系統 %s が残っていない",
    (legacy) => {
      const pattern = new RegExp(`\\b${legacy}\\b(?!s)`);
      const offenders = sourceFiles(SRC).filter((path) =>
        pattern.test(stripComments(readFileSync(path, "utf8")))
      );
      expect(offenders).toEqual([]);
    }
  );

  it("button.css は BaseLayout から全ページに読まれる", () => {
    expect(read("layouts/BaseLayout.astro")).toContain(
      'import "../styles/button.css"'
    );
  });

  it.each(["styles/button.css", "styles/toolbar-button.css"])(
    "%s は直書きの色と角丸を持たない",
    (file) => {
      const css = stripComments(read(file));
      expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(css).not.toMatch(/\brgba?\(/);
      for (const [, value] of css.matchAll(/border-radius:\s*([^;]+);/g)) {
        expect(value!.trim()).toBe("0");
      }
    }
  );
});
