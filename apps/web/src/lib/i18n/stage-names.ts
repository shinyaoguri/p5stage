/**
 * ステージに保存した識別子と既定の名前を、画面の言語で見せる (#1314)。
 *
 * 識別子 (「部屋2」「奥」「点1」) と、置いたときに付く名前は日本語のまま保存する。版の判定と、
 * 前に保存したステージの読み方を変えないため。ここにない名前 (書いた人が付けたもの・GLB の
 * ファイル名) は、どの言語でもそのまま出す。
 */

import type { Locale } from "./locale";

const CODES: Record<string, string> = {
  部屋: "Room",
  奥: "Back",
  左: "Left",
  床: "Floor",
  手前: "Front",
  右: "Right",
  天井: "Ceiling",
};

const FACES: Record<string, readonly [code: string, en: string, ja: string]> = {
  前: ["F", "Front", "正面"],
  上: ["T", "Top", "上面"],
  左: ["L", "Left", "左面"],
  右: ["R", "Right", "右面"],
  後: ["B", "Back", "背面"],
  斜: ["S", "Slope", "斜面"],
};

const NAMES: Record<string, string> = {
  奥の壁: "Back wall",
  左の壁: "Left wall",
  床: "Floor",
  手前の壁: "Front wall",
  右の壁: "Right wall",
  天井: "Ceiling",
  壁: "Wall",
  箱: "Box",
  斜面: "Slope",
  多面体: "Polyhedron",
  板: "Panel",
  面: "Surface",
  台: "Platform",
  基準点: "Reference point",
  "天井・正面": "Ceiling, front",
  新しい置き場所: "New position",
  ディスプレイ: "Display",
  プロジェクタの画面: "Projected screen",
};

export function stageNames(locale: Locale) {
  if (locale === "ja")
    return {
      code: (code: string) => code,
      name: (name: string) => name,
      faceCode: (solid: string, face: string) => solid + face,
      faceName: (face: string) => FACES[face]?.[2] ?? `面 ${face}`,
    };
  return {
    /** 部屋・部屋の面・基準点の識別子。 */
    code(code: string) {
      const [, word = "", n = ""] = /^(\D+)(\d*)$/.exec(code) ?? [];
      if (word === "点") return `P${n}`;
      const en = CODES[word];
      return en === undefined ? code : n === "" ? en : `${en} ${n}`;
    },
    /** 置いたときに付く名前。 */
    name: (name: string) => NAMES[name] ?? name,
    /** 立体の面。`face` は `polygons` が付けた印 (「前」・多面体なら番号)。 */
    faceCode: (solid: string, face: string) =>
      FACES[face] ? `${solid}-${FACES[face][0]}` : solid + face,
    faceName: (face: string) => FACES[face]?.[1] ?? `Face ${face}`,
  };
}
