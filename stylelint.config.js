/**
 * stylelint は ADR 0064 の線 (色は変数だけ・角は 0・影は inset と暗い面の発光だけ) を縛るためだけに置く (#435)。
 * 書式は Prettier の担当なので、書式のルールは入れない。
 *
 * - 既存の違反は「移行待ちの一覧」(`stylelint-suppressions.json`) に入っている。直したら
 *   `npm run lint:css -- --suppress` で一覧から外す (外し忘れは `check:style-suppressions` が落とす)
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
      // 影は使わない。inset の線と、暗い面のティールの発光だけ (決定 4・追記「発光」)
      "box-shadow": ["none", "inherit", "/^inset\\b/", "var(--glow)"],
      "text-shadow": ["none", "inherit", "var(--glow)"],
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
  ],
};
