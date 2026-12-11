/**
 * stylelint は ADR 0064 の線 (色は変数だけ・角は 0・影は inset と暗い面の発光だけ) を縛るためだけに置く (#435)。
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
      // 値の正本。ここだけは色をじかに書く
      files: ["apps/web/src/styles/tokens.css"],
      rules: {
        "color-no-hex": null,
        "function-disallowed-list": ["drop-shadow"],
      },
    },
    {
      // エディタのコードの文字だけは影で作品に重ねる (ADR 0076)。値は設定から組む
      // CSS 変数 1 つに限り、ほかの影は引き続き使わない。ファイルのタブもコードの欄の
      // 上端で作品に重なるので同じ影を引く (ADR 0099 決定 4)
      files: [
        "apps/web/src/styles/editor-overlay.css",
        "apps/web/src/styles/file-tabs.css",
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
      // 作品ページの「重ね」のコードも、エディタと同じく影で作品に重ねる (ADR 0076 /
      // ADR 0079)。値はファイルの中で組む CSS 変数 1 つに限る
      files: ["apps/web/src/styles/sketch-view.css"],
      rules: {
        "declaration-property-value-allowed-list": {
          "/^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/":
            ["0"],
          "box-shadow": ["none", "inherit", "/^inset\\b/"],
          "text-shadow": ["none", "inherit", "var(--sketch-code-shadow)"],
        },
      },
    },
  ],
};
