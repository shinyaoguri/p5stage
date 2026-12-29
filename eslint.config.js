import js from "@eslint/js";
import eslintPluginAstro from "eslint-plugin-astro";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";
import { readFileSync } from "node:fs";

import { bothLanguages } from "./scripts/eslint-both-languages.mjs";

/** p5.js のグローバルモードで使える名前 (同梱の `types/global.d.ts` の宣言)。 */
function p5Globals() {
  const source = readFileSync(
    new URL("node_modules/p5/types/global.d.ts", import.meta.url),
    "utf8"
  );
  const names = source.matchAll(/^\s*(?:function|const|let|var) (\w+)/gm);
  return Object.fromEntries([...names].map(([, name]) => [name, "writable"]));
}

/** 片方の言語だけで書いてよいファイル (scripts/eslint-both-languages.mjs)。足すときは理由の組に入れる。 */
const ONE_LANGUAGE = [
  // 運営者と開発者だけが見る画面。日本語だけで書く
  "apps/web/src/pages/admin/**",
  "apps/web/src/components/admin/**",
  "apps/web/src/lib/admin/**",
  "apps/web/src/lib/release/dev-gate.ts",
  "apps/web/src/demo/**",
  "apps/web/src/pages/design.astro",
  "apps/web/src/pages/design.astro/**",
  "apps/web/src/components/design-trials/**",
  "apps/web/src/components/{DesignTrial,DesignTrialOption,EditorToolsSpecimen}.astro",
  // 言語ごとに 1 ファイルずつ書く長い文書
  "apps/web/src/components/legal/*{Ja,En}.astro",
  // 1 つのファイルに両方の言語を並べて書き出すもの (Gist に置く LICENSE)
  "apps/web/src/lib/sketches/license.ts",
  // ステージに保存する識別子。日本語のまま保存し、stage-names.ts で訳して見せる
  "apps/web/src/lib/i18n/stage-names.ts",
  "apps/web/src/lib/stages/room.ts",
  "apps/web/src/components/stages/shapes.ts",
  // API の応答の message だけを組むもの。英語は lib/i18n/api-errors.ts が符号から出す
  "apps/web/src/pages/api/**",
  "apps/web/src/lib/assets/{asset,manifest-check,sniff}.ts",
  "apps/web/src/lib/limits/{creation,response}.ts",
  "apps/web/src/lib/sketches/{delivery,older-revisions}.ts",
  "apps/web/src/lib/collections/collection.ts",
  "apps/web/src/lib/studios/{input,template}.ts",
];

// ADR 0161。静的な import・再 export と、import() のパスから分かる依存先に同じ境界を適用する。
function uiImports(directory, blocked, message) {
  return {
    files: [`apps/web/src/${directory}/**/*.ts`],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ regex: blocked.source, caseSensitive: true, message }] },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: `:matches(ImportExpression, TSImportType)[source.value=${blocked}]`,
          message,
        },
        // テンプレートは最初の式までの固定部分で判定する。
        {
          selector: `ImportExpression[source.quasis.0.value.cooked=${blocked}]`,
          message,
        },
      ],
    },
  };
}

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.astro/**",
      "**/.wrangler/**",
      // 並行セッション用の worktree。リポジトリ一式が入れ子で入るので、
      // 無視しないと typescript-eslint が根を決められなくなる (#84)
      "**/.claude/worktrees/**",
      "**/worker-configuration.d.ts",
      "playwright-report/**",
      "test-results/**",
      "blob-report/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...eslintPluginAstro.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.worker },
    },
  },
  // サイト (本体) ではネイティブの confirm / alert を使わない (#471、ADR 0064 追記)。
  // 墨の面にならず、危険の色も動詞の答えも出せない。確認は scripts/ui/confirm-dialog.ts。
  {
    files: ["apps/web/src/**/*.{ts,astro}"],
    rules: {
      "no-restricted-globals": [
        "error",
        {
          name: "confirm",
          message: "scripts/ui/confirm-dialog.ts の askConfirm を使う (#471)",
        },
        {
          name: "alert",
          message: "失敗は askConfirm の run かトーストで知らせる (#471)",
        },
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "window",
          property: "confirm",
          message: "scripts/ui/confirm-dialog.ts の askConfirm を使う (#471)",
        },
        {
          object: "window",
          property: "alert",
          message: "失敗は askConfirm の run かトーストで知らせる (#471)",
        },
      ],
    },
  },
  // 画面の文言は英語と日本語の両方を書く (#1328 / ADR 0971)。
  { plugins: { p5stage: { rules: { "both-languages": bothLanguages } } } },
  {
    files: ["apps/web/src/**/*.{ts,astro}", "packages/shared/src/**/*.ts"],
    ignores: ONE_LANGUAGE,
    rules: { "p5stage/both-languages": "error" },
  },
  // API の応答を組む側。符号と並べた message は日本語だけでよい
  {
    files: [
      "apps/web/src/{lib,pages/api}/**/*.ts",
      "packages/shared/src/**/*.ts",
    ],
    ignores: ONE_LANGUAGE,
    rules: { "p5stage/both-languages": ["error", { server: true }] },
  },
  uiImports(
    "scripts/ui",
    /^monaco-editor(?:\/|$)|(?:^|\/)(?:\.\.|scripts)\/(?:editor|auth|sketch|preview-host)(?:[./?#]|$)/,
    "機能側から共通 UI を呼び出す。共有の計算と型は lib に置く (ADR 0161)"
  ),
  uiImports(
    "lib/ui",
    /(?:^|\/)(?:scripts|pages|layouts|components)(?:\/|$)|^monaco-editor(?:\/|$)/,
    "lib/ui の計算と型は画面やブラウザ用スクリプトに依存させない (ADR 0161)"
  ),
  // ビルド設定・Vitest 設定は Node で動く
  {
    files: ["**/*.config.{js,mjs,ts}"],
    languageOptions: { globals: globals.node },
  },
  // E2E は Playwright (Node) が動かす。偽 GitHub (e2e/fake-github) も同じ。
  {
    files: ["e2e/**/*.ts"],
    languageOptions: { globals: globals.node },
  },
  // CI を支えるスクリプトの検査も Node (Vitest) が動かす。
  {
    files: ["scripts/**/*.{ts,mjs}"],
    languageOptions: { globals: globals.node },
  },
  // サンプル作品のコード (npm run seed:samples が置く)。p5.js のグローバルモードで書く
  // classic script なので、p5.js の名前は**同梱の型定義から**拾って既知にする — 実在しない
  // 関数名の綴り違いは no-undef が拾える。`setup` や `draw` は型定義にも載っている名前を
  // 作品の側で宣言して p5.js に名前で呼ばせるものなので、宣言し直しも未使用も咎めない。
  {
    files: ["scripts/samples/sketches/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: { ...globals.browser, ...p5Globals() },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { vars: "local" }],
      "no-redeclare": ["error", { builtinGlobals: false }],
    },
  },
  prettier
);
