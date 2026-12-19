/** #1096 の比較専用。座標は m、箱は左奥の下端と各辺の長さ。 */
type Point = [number, number, number];
type Box = [number, number, number, number, number, number];
interface Room {
  id: string;
  name: string;
  owner: string;
  note: string;
  boxes: Box[];
  outputs: [Point, Point, string][];
  visibility: "public" | "unlisted";
}
const rooms: Room[] = [
  {
    id: "gallery",
    name: "白い箱の展示室",
    owner: "sora",
    visibility: "public",
    note: "高さの違う箱を重ね、奥の壁と床まで光が届く展示室。客席は箱の正面です。",
    boxes: [
      [2, 0, 1, 1.7, 1.5, 1.7],
      [2.5, 1.5, 1.2, 1, 1, 1],
      [4.3, 0, 1.2, 1, 1, 1],
      [5.8, 0, 0.6, 0.5, 2.6, 0.5],
    ],
    outputs: [
      [[1, 3.1, 4.9], [2.6, 1.2, 1.3], "1920 × 1080"],
      [[6.9, 3.1, 4.9], [4.8, 1.1, 1.4], "1920 × 1080"],
      [[4, 3.6, 3], [4, 0, 3], "1280 × 800"],
    ],
  },
  {
    id: "steps",
    name: "ひな壇の講堂",
    owner: "ito",
    visibility: "public",
    note: "奥へ向かって三段に上がるひな壇。二つの出力で左右の段に光を当てます。",
    boxes: [
      [0.6, 0, 0.3, 6.8, 1.65, 1.05],
      [0.6, 0, 1.35, 6.8, 1.1, 1.05],
      [0.6, 0, 2.4, 6.8, 0.55, 1.05],
    ],
    outputs: [
      [[2, 3.3, 4.6], [2, 1, 1.5], "1920 × 1080"],
      [[6, 3.3, 4.6], [6, 1, 1.5], "1920 × 1080"],
    ],
  },
  {
    id: "passage",
    name: "三枚の板の回廊",
    owner: "umi",
    visibility: "public",
    note: "高さの違う三枚の板を奥へずらして配置。斜めから一台で投影します。",
    boxes: [
      [0.8, 0, 2.8, 1.7, 2.1, 0.16],
      [3.1, 0, 1.6, 1.7, 2.6, 0.16],
      [5.4, 0, 0.4, 1.7, 3.1, 0.16],
    ],
    outputs: [[[5.5, 3.2, 5], [3.5, 1.3, 1.5], "3840 × 2160"]],
  },
  {
    id: "store",
    name: "非掲載の倉庫",
    owner: "ito",
    visibility: "unlisted",
    note: "",
    boxes: [],
    outputs: [],
  },
];
export const viewer = "ito";
export const examples = rooms.filter((s) => s.visibility === "public");

// 一覧も詳細も同じ模型を使う。見本の光線は向きだけを示し、投影範囲を表さない。
export function drawing(room: Room, top: boolean) {
  const point = ([x, y, z]: Point) =>
    top
      ? [88 + x * 38, 22 + z * 38]
      : [34 + 38 * x + 21 * z, 137 - 37 * y + 3 * x + 15 * z];
  const paths: { d: string; fill: string; line: string }[] = [];
  function draw(pts: Point[], fill = "none", line = "edge") {
    paths.push({
      d:
        "M" +
        pts
          .map((v) =>
            point(v)
              .map((x) => x.toFixed(1))
              .join(",")
          )
          .join("L") +
        (fill === "none" ? "" : "Z"),
      fill,
      line,
    });
  }
  if (!top) {
    draw(
      [
        [0, 0, 0],
        [8, 0, 0],
        [8, 3.5, 0],
        [0, 3.5, 0],
      ],
      "wall"
    );
    draw(
      [
        [8, 0, 0],
        [8, 0, 6],
        [8, 3.5, 6],
        [8, 3.5, 0],
      ],
      "side"
    );
  }
  draw(
    [
      [0, 0, 0],
      [8, 0, 0],
      [8, 0, 6],
      [0, 0, 6],
    ],
    "floor"
  );
  for (let i = 1; i < 8; i++)
    draw(
      [
        [i, 0, 0],
        [i, 0, 6],
      ],
      "none",
      "grid"
    );
  for (let i = 1; i < 6; i++)
    draw(
      [
        [0, 0, i],
        [8, 0, i],
      ],
      "none",
      "grid"
    );
  for (const [x, y, z, w, h, d] of [...room.boxes].sort(
    (a, b) => a[1] - b[1] || a[2] - b[2]
  )) {
    if (!top) {
      draw(
        [
          [x, y, z],
          [x, y, z + d],
          [x, y + h, z + d],
          [x, y + h, z],
        ],
        "left"
      );
      draw(
        [
          [x, y, z + d],
          [x + w, y, z + d],
          [x + w, y + h, z + d],
          [x, y + h, z + d],
        ],
        "front"
      );
    }
    draw(
      [
        [x, y + h, z],
        [x + w, y + h, z],
        [x + w, y + h, z + d],
        [x, y + h, z + d],
      ],
      "lid"
    );
  }
  const lamps = room.outputs.map(([from, to], index) => {
    draw([from, to], "none", "beam");
    const [x, y] = point(from);
    return { x, y, n: index + 1 };
  });
  return { paths, lamps };
}
