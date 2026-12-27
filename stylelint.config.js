/**
 * stylelint は ADR 0064 の色・角・影 (#435) と、共通メニュー・ツールバーの余白 (#1056) を検査する。
 * 書式は Prettier の担当なので、書式のルールは入れない。
 *
 * - 移行待ちの一覧 (`stylelint-suppressions.json`) は #577 で空になった。新しい違反は一覧に足さず直す
 *   (一覧は減る一方で、`check:style-suppressions` がいまの違反と一致するかを見る)
 * - 意図した例外は `/* stylelint-disable-next-line <ルール> -- 理由 *\/` で残す。理由の無い無効化は落ちる
 */

/** 色をじかに書く関数。色は `tokens.css` の変数 (と `color-mix()` での混ぜ合わせ) だけで書く */
const COLOR_FUNCTIONS = [
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
];

/** @type {import("stylelint").Config} */
export default {
  extends: ["stylelint-config-html/astro"],
  reportDescriptionlessDisables: true,
  reportInvalidScopeDisables: true,
  reportNeedlessDisables: true,
  rules: {
    // 色は変数だけ (決定 2)
    "color-no-hex": true,
    "color-named": "never",
    // `drop-shadow()` も影 (決定 4)
    "function-disallowed-list": [...COLOR_FUNCTIONS, "drop-shadow"],
    "declaration-property-value-allowed-list": {
      // 角は 0 (決定 4)
      "/^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/": [
        "0",
      ],
      // 影も発光も使わない。inset の線だけ (ADR 0064 決定 4・ADR 0067 決定 3)
      "box-shadow": ["none", "inherit", "/^inset\\b/"],
      "text-shadow": ["none", "inherit"],
    },
  },
  overrides: [
    {
      files: [
        "apps/web/src/styles/menu.css",
        "apps/web/src/styles/bar-menu.css",
        "apps/web/src/styles/toolbar-button.css",
      ],
      rules: {
        // 許す単位を空にして、複合値や calc() の中も含めて直書きを防ぐ。
        // 単位のない 0・倍率、auto、var() は使える。変数の定義は check:css-vars が見る。
        "declaration-property-unit-allowed-list": {
          "/^(margin|padding)(-|$)/i": [],
          "/^(grid-)?(row-|column-)?gap$/i": [],
        },
      },
    },
    {
      // 値の正本。ここだけは色をじかに書く
      files: ["apps/web/src/styles/tokens.css"],
      rules: {
        "color-no-hex": null,
        "function-disallowed-list": ["drop-shadow"],
      },
    },
    {
      // 作品に重ねる文字だけは影と縁を付けてよい (ADR 0076 / ADR 1276)。値は設定から組む
      // CSS 変数 1 つに限り、ほかの影は引き続き使わない。ファイルのタブもコードの欄の
      // 上端で作品に重なるので同じ影を引く (ADR 0099 決定 4)。枠も地も無いログも同じ
      // (ADR 0069 の #1293 の追記)
      files: [
        "apps/web/src/styles/editor-overlay.css",
        "apps/web/src/styles/file-tabs.css",
        "apps/web/src/styles/console-panel.css",
      ],
      rules: {
        "declaration-property-value-allowed-list": {
          "/^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/":
            ["0"],
          "box-shadow": ["none", "inherit", "/^inset\\b/"],
          "text-shadow": ["none", "inherit", "var(--editor-text-shadow)"],
        },
      },
    },
    {
      // 作品ページとコレクションの「重ね」のコードも、エディタと同じ変数を引く (ADR 1276 /
      // ADR 0079)。値はファイルの中で組む CSS 変数 1 つに限る
      files: ["apps/web/src/styles/sketch-work.css"],
      rules: {
        "declaration-property-value-allowed-list": {
          "/^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/":
            ["0"],
          "box-shadow": ["none", "inherit", "/^inset\\b/"],
          "text-shadow": ["none", "inherit", "var(--editor-text-shadow, none)"],
        },
      },
    },
  ],
};
