/**
 * 入力・チップ・タブ・アバターを ADR 0064 の見た目にそろえたこと (#415)。
 *
 * 入力は `styles/field.css` の `.field`、チップは `styles/chip.css` の `.chip` に寄せ、
 * 切り替え (segmented-switch)・ファイルのタブ・アバターは角を 0 にしてトークンから色を引く。
 * 見るのは、部品が全ページに読まれること・直書きの色や角丸が戻ってこないこと・
 * スタジオの入力欄が共通の `.field` を名乗っていること。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

const read = (relative: string) => readFileSync(join(SRC, relative), "utf8");

/** コメントを除いた中身。経緯の説明に古い値が出てくるのは構わない。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** CSS ファイルはそのまま、Astro は `<style>` の中身だけ。 */
function styleOf(relative: string): string {
  const source = read(relative);
  if (!relative.endsWith(".astro")) return stripComments(source);
  const blocks = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)];
  return stripComments(blocks.map((block) => block[1]).join("\n"));
}

/** `selector {` で始まる規則の中身 (入れ子は無い前提)。見つからなければ null。 */
function ruleBody(css: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[}\\s,])${escaped}\\s*\\{([^}]*)\\}`).exec(
    css
  );
  return match ? match[1]! : null;
}

describe("入力・チップの部品", () => {
  it.each(["field.css", "chip.css"])(
    "%s は BaseLayout から全ページに読まれる",
    (file) => {
      expect(read("layouts/BaseLayout.astro")).toContain(
        `import "../styles/${file}"`
      );
    }
  );

  it.each([
    "styles/field.css",
    "styles/chip.css",
    "styles/segmented-switch.css",
    "styles/file-tabs.css",
    "styles/studio-forms.css",
    "styles/studio-submit.css",
    "components/SearchForm.astro",
    "components/TagChips.astro",
  ])("%s は直書きの色と角丸を持たない", (file) => {
    const css = styleOf(file);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\brgba?\(/);
    for (const [, value] of css.matchAll(/border-radius:\s*([^;]+);/g)) {
      expect(value!.trim()).toBe("0");
    }
  });
});

describe("アバターとチップは四角", () => {
  it.each([
    ["styles/account-panel.css", ".account-avatar"],
    ["styles/reactions.css", ".reaction-bubble-avatar"],
    ["styles/reactions.css", ".reaction-bubble"],
    ["styles/reactions.css", ".reaction-picker"],
    ["styles/reactions.css", ".reaction-send"],
    ["components/SiteHeader.astro", ".site-account :global(.site-avatar)"],
    [
      "components/SiteHeader.astro",
      ".site-account :global(.site-account-toggle)",
    ],
    ["pages/studios/[id]/index.astro", ".member-list img"],
    ["components/ProfileFrame.astro", ".avatar"],
    ["components/ProfileFrame.astro", ".badge"],
    ["styles/sketch-bar.css", ".sketch-avatar"],
    ["styles/sketch-bar.css", ".sketch-bar .site-avatar"],
  ])("%s の %s に丸い角が無い", (file, selector) => {
    const body = ruleBody(styleOf(file), selector);
    expect(body, `${selector} の規則が見つからない`).not.toBeNull();
    expect(body).not.toMatch(/border-radius:\s*(50%|999px)/);
  });
});

describe("スタジオの入力欄は共通の .field", () => {
  it.each([
    "pages/studios/index.astro",
    "pages/studios/[id]/index.astro",
    "pages/studios/[id]/settings.astro",
    "components/CollectionForm.astro",
  ])("%s の文字の欄・複数行・選択は .field を名乗る", (file) => {
    const tags = [
      ...read(file).matchAll(/<(?:input|textarea|select)\b[^>]*>/g),
    ].map((match) => match[0]);
    const fields = tags.filter(
      (tag) => !/type="(?:checkbox|radio|hidden)"/.test(tag)
    );
    expect(fields.length).toBeGreaterThan(0);
    const missing = fields.filter((tag) => !/class="[^"]*\bfield\b/.test(tag));
    expect(missing).toEqual([]);
  });
});
