import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint();
async function violations(file: string, code: string) {
  const [result] = await eslint.lintText(code, {
    filePath: "apps/web/src/" + file,
  });
  return result!.messages.map(({ ruleId }) => ruleId);
}

it.each([
  ["scripts/ui/test.ts", 'import "../preview-host";'],
  [
    "scripts/ui/test.ts",
    'export { loadRevisionFiles } from "../sketch/revision-files";',
  ],
  ["scripts/ui/deep/test.ts", 'export * from "../../auth/consent-dialog";'],
  [
    "scripts/ui/test.ts",
    'export type { AuthorPresenceState } from "../sketch/author-presence";',
  ],
  ["scripts/ui/test.ts", 'import "../../scripts/editor/inspector";'],
  ["scripts/ui/test.ts", 'import "monaco-editor";'],
  ["scripts/ui/test.ts", 'import "monaco-editor/esm/vs/editor/editor.api";'],
  ["lib/ui/test.ts", 'import "../../scripts/ui/menu";'],
  ["lib/ui/deep/test.ts", 'export * from "../../../pages/index.astro";'],
  ["lib/ui/test.ts", 'import "../../components/SketchGrid.astro";'],
  ["lib/ui/test.ts", 'import "../../layouts/BaseLayout.astro";'],
])("%s からの静的な逆向きの依存を拒む %s", async (file, code) => {
  expect(await violations(file, code)).toEqual(["no-restricted-imports"]);
});

it.each([
  ["scripts/ui/test.ts", 'void import("../editor/monaco");'],
  ["scripts/ui/test.ts", "void import(`../auth/consent-dialog`);"],
  ["scripts/ui/test.ts", "void import(`../sketch/${name}`);"],
  [
    "scripts/ui/test.ts",
    'export type State = import("../sketch/author-presence").AuthorPresenceState;',
  ],
  ["scripts/ui/deep/test.ts", 'void import("../../preview-host.ts");'],
  [
    "scripts/ui/test.ts",
    'void import("monaco-editor/esm/vs/editor/editor.api");',
  ],
  ["lib/ui/test.ts", 'void import("../../scripts/ui/menu");'],
])("%s からの動的な逆向きの依存を拒む %s", async (file, code) => {
  expect(await violations(file, code)).toEqual(["no-restricted-syntax"]);
});

it.each([
  [
    "scripts/ui/test.ts",
    'export type { AuthorPresenceState } from "../../lib/live/presence";',
  ],
  ["scripts/ui/test.ts", 'import "../../lib/sketches/card-entry";'],
  ["scripts/ui/test.ts", 'void import("./menu");'],
  // 計算されたパスの解決や、読み込み先の先までは追わない。
  [
    "scripts/ui/test.ts",
    'const path = "../auth/consent-dialog"; void import(path);',
  ],
  ["scripts/sketch/test.ts", 'import "../ui/menu";'],
  ["scripts/editor/test.ts", 'import "monaco-editor";'],
  ["lib/ui/test.ts", 'import "./frame-geometry";'],
  ["lib/ui/test.ts", 'import "lucide-static";'],
])("%s で許す依存 %s", async (file, code) => {
  expect(await violations(file, code)).toEqual([]);
});
