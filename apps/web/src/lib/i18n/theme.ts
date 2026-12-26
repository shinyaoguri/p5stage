/** テーマを選ぶ画面の文言 (#1311)。テーマの名前は `lib/theme-presets.ts` が持つ。 */

import { defineMessages } from "./messages";

export const themeMessages = defineMessages(
  {
    theme: "Theme",
    close: "Close themes",
    bg: "Background",
    fg: "Text",
    accent: "Accent",
    colorCode: (color: string) => `${color} color code`,
    adjusted: (color: string) => `Shown as ${color} for readability`,
  },
  {
    theme: "テーマ",
    close: "テーマを閉じる",
    bg: "背景",
    fg: "文字",
    accent: "主色",
    colorCode: (color) => `${color}の番号`,
    adjusted: (color) => `読めるように ${color} で表示しています`,
  }
);
