/**
 * 用意したテーマの一覧 (#1298 / ADR 1298)。テーマを足す・直す・外すときは、このファイルだけを
 * 触ればよい。選ぶ画面・エディタの配色・見本帳は、ここから組まれる。
 *
 * - **足す**: 1 件書く。`bg` は地、`fg` は文字、`accent` は操作やリンクの主色で、補助の文字・
 *   面・罫は 3 色から組まれる。色は小文字の `#rrggbb` で書く
 * - **直す**: 名前・色・並び・分類は自由に変えてよい。選んでいる人の画面も、次に開いたとき
 *   新しい色に替わる
 * - **外す**: 消してよい。選んでいた人は既定のテーマに戻る
 * - `id` は端末が覚えている名前なので、出した後は変えない (変えると、外したのと同じになる)
 * - `teal` (既定) と `light` は外せない。この 2 つの色は styles/tokens.css にもあり、
 *   両方をそろえて直す
 *
 * 読めない色・ライブや危険と紛らわしい主色・ほかとほぼ同じテーマは、test/theme.test.ts が
 * 名前を挙げて落とす。
 */

import type { ThemeColors } from "./theme";

/** 選ぶ画面での分け方と、その見出し。 */
export const THEME_GROUPS = {
  dark: "暗い背景",
  light: "明るい背景",
  color: "色のある背景",
} as const;

/** 用意したテーマ。並びは選ぶ画面の順で、先頭が既定。 */
export const THEMES = [
  {
    id: "teal",
    label: "ティール",
    group: "dark",
    colors: { bg: "#0b0b0c", fg: "#f2f2ee", accent: "#3df5d6" },
  },
  {
    id: "lavender",
    label: "ラベンダー",
    group: "dark",
    colors: { bg: "#0f0d18", fg: "#f0eef8", accent: "#b9a4ff" },
  },
  {
    id: "lime",
    label: "ライム",
    group: "dark",
    colors: { bg: "#0c0f09", fg: "#f0f3e8", accent: "#c6f04a" },
  },
  {
    id: "pink",
    label: "ピンク",
    group: "dark",
    colors: { bg: "#140b11", fg: "#f8eef3", accent: "#ff8fc7" },
  },
  {
    id: "sky",
    label: "スカイ",
    group: "dark",
    colors: { bg: "#080f14", fg: "#ecf4f8", accent: "#35bdf7" },
  },
  {
    id: "orange",
    label: "オレンジ",
    group: "dark",
    colors: { bg: "#120c08", fg: "#f8f1ea", accent: "#ff8a3d" },
  },
  {
    id: "magenta",
    label: "マゼンタ",
    group: "dark",
    colors: { bg: "#120914", fg: "#f7ecf8", accent: "#ea6bff" },
  },
  {
    id: "mono",
    label: "モノクロ",
    group: "dark",
    colors: { bg: "#000000", fg: "#f2f2f2", accent: "#f2f2f2" },
  },
  {
    id: "light",
    label: "ライト",
    group: "light",
    colors: { bg: "#f6f6f1", fg: "#0b0b0c", accent: "#00756a" },
  },
  {
    id: "indigo",
    label: "インディゴ",
    group: "light",
    colors: { bg: "#f3f3fa", fg: "#0d0c16", accent: "#4a3fc0" },
  },
  {
    id: "rose",
    label: "ローズ",
    group: "light",
    colors: { bg: "#faf3f4", fg: "#160b0f", accent: "#a3195b" },
  },
  {
    id: "plum",
    label: "プラム",
    group: "light",
    colors: { bg: "#f8f3fa", fg: "#150b18", accent: "#8a1fae" },
  },
  {
    id: "moss",
    label: "モス",
    group: "light",
    colors: { bg: "#f3f6ec", fg: "#0e1408", accent: "#5a6100" },
  },
  {
    id: "sand",
    label: "サンド",
    group: "light",
    colors: { bg: "#f6eddc", fg: "#241708", accent: "#6b3216" },
  },
  {
    id: "marine",
    label: "マリン",
    group: "light",
    colors: { bg: "#eef5f8", fg: "#08141a", accent: "#0a4fd6" },
  },
  {
    id: "white",
    label: "ホワイト",
    group: "light",
    colors: { bg: "#ffffff", fg: "#000000", accent: "#000000" },
  },
  {
    id: "navy",
    label: "ネイビー",
    group: "color",
    colors: { bg: "#101d42", fg: "#eef2ff", accent: "#7de3ff" },
  },
  {
    id: "forest",
    label: "フォレスト",
    group: "color",
    colors: { bg: "#10332a", fg: "#eef5ea", accent: "#eaf06a" },
  },
  {
    id: "wine",
    label: "ワイン",
    group: "color",
    colors: { bg: "#3b0d1f", fg: "#fbeaf0", accent: "#ffa9c4" },
  },
  {
    id: "cocoa",
    label: "ココア",
    group: "color",
    colors: { bg: "#2e1d14", fg: "#f8eee4", accent: "#8fe3c8" },
  },
  {
    id: "blue",
    label: "ブルー",
    group: "color",
    colors: { bg: "#1230c4", fg: "#ffffff", accent: "#ffee55" },
  },
  {
    id: "sakura",
    label: "サクラ",
    group: "color",
    colors: { bg: "#ffcfdd", fg: "#2b0a18", accent: "#8a0f52" },
  },
  {
    id: "lemon",
    label: "レモン",
    group: "color",
    colors: { bg: "#ffe94a", fg: "#14140a", accent: "#1f35b8" },
  },
  {
    id: "soda",
    label: "ソーダ",
    group: "color",
    colors: { bg: "#a5ebe3", fg: "#06221f", accent: "#8c1261" },
  },
] as const satisfies readonly {
  id: string;
  label: string;
  group: keyof typeof THEME_GROUPS;
  colors: ThemeColors;
}[];
