/**
 * p5.js の資料の分類 (#1378)。どの関数がどの分類かは p5 のコードの注記から決まり
 * (`vite/p5-reference.ts`)、ここは並びと名前と、注記の無い関数の行き先だけを持つ。
 */
import type { Localized } from "@p5stage/shared";

import type { ReferenceRow } from "./reference-data";

export interface GenreSection {
  readonly label: Localized;
  readonly names: readonly string[];
}

export interface Genre {
  readonly id: string;
  readonly label: Localized;
  /** 分類の中身が分かる、よく使う関数。 */
  readonly samples: readonly string[];
  readonly sections: readonly GenreSection[];
}

type Definition = Omit<Genre, "sections"> & {
  /** p5 の分類と、その見出し。 */
  readonly sections: readonly (readonly [key: string, label: Localized])[];
};

const SHADER_VARIABLES = "p5.strands/Variables";
const SHADER_FUNCTIONS = "p5.strands/Functions";

const DEFINITIONS: readonly Definition[] = [
  {
    id: "basics",
    label: { en: "Basics", ja: "基本" },
    samples: ["setup", "draw", "createCanvas"],
    sections: [
      ["Structure/Structure", { en: "Program flow", ja: "実行の流れ" }],
      ["Rendering/Rendering", { en: "Canvas", ja: "キャンバス" }],
      ["Environment/Environment", { en: "Environment", ja: "画面と環境" }],
      ["Loading/", { en: "Loading", ja: "読み込み中" }],
    ],
  },
  {
    id: "shape",
    label: { en: "Shapes", ja: "図形" },
    samples: ["circle", "rect", "line"],
    sections: [
      ["Shape/2D Primitives", { en: "Primitives", ja: "基本の図形" }],
      ["Shape/Attributes", { en: "Line and position", ja: "線と位置の決め方" }],
      ["Shape/Curves", { en: "Curves", ja: "曲線" }],
      ["Shape/Custom Shapes", { en: "Custom shapes", ja: "自由な形" }],
      ["Shape/p5.svg", { en: "SVG", ja: "SVG" }],
    ],
  },
  {
    id: "color",
    label: { en: "Color", ja: "色" },
    samples: ["background", "fill", "stroke"],
    sections: [
      ["Color/Setting", { en: "Setting", ja: "色を付ける" }],
      [
        "Color/Creating & Reading",
        { en: "Creating and reading", ja: "色を作る・調べる" },
      ],
    ],
  },
  {
    id: "transform",
    label: { en: "Transform", ja: "変形" },
    samples: ["translate", "rotate", "push"],
    sections: [["Transform/Transform", { en: "Transform", ja: "変形" }]],
  },
  {
    id: "math",
    label: { en: "Math", ja: "数学" },
    samples: ["random", "map", "sin"],
    sections: [
      ["Math/Calculation", { en: "Calculation", ja: "計算" }],
      ["Math/Random", { en: "Random", ja: "乱数" }],
      ["Math/Noise", { en: "Noise", ja: "ノイズ" }],
      ["Math/Trigonometry", { en: "Angles", ja: "角度と三角関数" }],
      ["Math/", { en: "Vectors", ja: "ベクトル" }],
      ["Math/Quaternion", { en: "Quaternions", ja: "四元数" }],
    ],
  },
  {
    id: "input",
    label: { en: "Input", ja: "マウスとキー" },
    samples: ["mousePressed", "keyPressed"],
    sections: [
      ["Events/Pointer", { en: "Mouse and touch", ja: "マウスとタッチ" }],
      ["Events/Keyboard", { en: "Keyboard", ja: "キーボード" }],
      ["Events/Acceleration", { en: "Device motion", ja: "端末の動き" }],
    ],
  },
  {
    id: "text",
    label: { en: "Text", ja: "文字" },
    samples: ["text", "textSize", "textFont"],
    sections: [["Typography/", { en: "Text", ja: "文字" }]],
  },
  {
    id: "image",
    label: { en: "Images", ja: "画像" },
    samples: ["loadImage", "image", "tint"],
    sections: [
      [
        "Image/Loading & Displaying",
        { en: "Loading and displaying", ja: "読み込む・見せる" },
      ],
      ["Image/Image", { en: "Creating and saving", ja: "作る・保存する" }],
      ["Image/Pixels", { en: "Pixels", ja: "画素" }],
    ],
  },
  {
    id: "3d",
    label: { en: "3D", ja: "3D" },
    samples: ["box", "sphere", "lights"],
    sections: [
      ["Shape/3D Primitives", { en: "Solids", ja: "立体" }],
      ["Shape/3D Models", { en: "Models", ja: "モデル" }],
      ["3D/Camera", { en: "Camera", ja: "カメラ" }],
      ["3D/Interaction", { en: "Moving the view", ja: "視点の操作" }],
      ["3D/Lights", { en: "Lights", ja: "光" }],
      ["3D/Material", { en: "Materials", ja: "質感" }],
    ],
  },
  {
    id: "data",
    label: { en: "Data", ja: "データ" },
    samples: ["loadJSON", "save", "millis"],
    sections: [
      ["IO/Input", { en: "Loading", ja: "読み込む" }],
      ["IO/Output", { en: "Saving", ja: "書き出す" }],
      ["Data/LocalStorage", { en: "Browser storage", ja: "ブラウザに残す" }],
      ["IO/Time & Date", { en: "Time and date", ja: "時刻と日付" }],
      ["Data/Conversion", { en: "Conversion", ja: "型を変える" }],
      [
        "Data/Utility Functions",
        { en: "Strings and arrays", ja: "文字列と配列" },
      ],
    ],
  },
  {
    id: "dom",
    label: { en: "Page elements", ja: "ページの部品" },
    samples: ["createSlider", "createButton"],
    sections: [["DOM/DOM", { en: "Page elements", ja: "ページの部品" }]],
  },
  {
    id: "shader",
    label: { en: "Shaders", ja: "シェーダー" },
    samples: ["buildColorShader", "mix"],
    sections: [
      ["3D/p5.strands", { en: "Building shaders", ja: "シェーダーを作る" }],
      [SHADER_FUNCTIONS, { en: "Calculation", ja: "計算" }],
      [SHADER_VARIABLES, { en: "Variables", ja: "変数" }],
    ],
  },
];

const KNOWN = new Set(
  DEFINITIONS.flatMap(({ sections }) => sections.map(([key]) => key))
);

/** 注記が無いか知らない分類の関数。p5.strands の関数は、上流のコードに注記が無い。 */
const UNLISTED: Readonly<Record<string, string>> = {
  remove: "Structure/Structure",
  addElement: "DOM/DOM",
  isMatrixArray: "Math/Calculation",
};

function sectionOf([name, , , section]: ReferenceRow): string {
  if (KNOWN.has(section)) return section;
  return (
    UNLISTED[name] ??
    (/^(uniform|varying|shared)[A-Z]|^([bi]?vec\d|bool|sampler(2D)?)$/.test(
      name
    )
      ? SHADER_VARIABLES
      : SHADER_FUNCTIONS)
  );
}

/** 索引を分類ごとに並べる。どの関数も 1 か所に入り、中は名前順にする。 */
export function groupByGenre(rows: readonly ReferenceRow[]): readonly Genre[] {
  const names = new Map<string, string[]>();
  for (const row of rows) {
    const key = sectionOf(row);
    names.set(key, [...(names.get(key) ?? []), row[0]]);
  }
  return DEFINITIONS.map(({ sections, ...genre }) => ({
    ...genre,
    sections: sections
      .map(([key, label]) => ({
        label,
        names: (names.get(key) ?? []).sort((a, b) => a.localeCompare(b)),
      }))
      .filter((section) => section.names.length > 0),
  }));
}

/** 上流の注記のうち、ここの表に無いもの。版を上げて分類が増えたらテストが知らせる。 */
export function unknownSections(rows: readonly ReferenceRow[]): string[] {
  return [
    ...new Set(rows.map(([, , , section]) => section).filter(Boolean)),
  ].filter((section) => !KNOWN.has(section));
}
