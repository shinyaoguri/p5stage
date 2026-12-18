import stylelint from "stylelint";
import { expect, it } from "vitest";

/** 実際のファイル名で、対象の絞り込みも含めて検査する (#1056)。 */
async function violations(file: string, declaration: string) {
  const { results } = await stylelint.lint({
    code: `.example { ${declaration}; }`,
    codeFilename: `apps/web/src/styles/${file}.css`,
  });
  return results[0]!.warnings.map(({ rule }) => rule);
}

it.each([
  ["menu", "gap: 7px"],
  ["bar-menu", "padding: 0 0.375rem"],
  ["menu", "padding: calc(var(--stroke) + 3px)"],
  ["toolbar-button", "padding-inline: .5rem"],
  ["menu", "margin-block-end: -1em"],
  ["menu", "margin-left: var(--space-1, 2px)"],
  ["menu", "column-gap: 1vw"],
  ["bar-menu", "row-gap: 2%"],
])("%s で余白の直書きを検出する %s", async (file, declaration) => {
  expect(await violations(file, declaration)).toEqual([
    "declaration-property-unit-allowed-list",
  ]);
});

it.each([
  ["menu", "gap: var(--space-1)"],
  ["menu", "margin: 0 auto"],
  ["bar-menu", "padding: 0 var(--space-3)"],
  ["menu", "padding: calc(var(--stroke) + var(--space-2))"],
  ["toolbar-button", "padding-inline: calc(var(--unit) / 2)"],
  ["menu", "inset: calc(var(--menu-top, 0px) + 10.5px) auto auto"],
  ["menu", "border: 1px solid var(--fg)"],
  ["sketch-grid", "gap: 2px"],
])("%s で許す指定 %s", async (file, declaration) => {
  expect(await violations(file, declaration)).toEqual([]);
});

it("余白の検査を加えても角の検査が残る", async () => {
  expect(await violations("menu", "border-radius: 2px")).toEqual([
    "declaration-property-value-allowed-list",
  ]);
});
