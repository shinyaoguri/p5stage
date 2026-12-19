/** Cast の操作卓と幕間の見本が使う演出。並べ替えても以前の選択を読めるよう、名前と保存値を分ける。 */
export const scenes = [
  {
    id: "echo",
    label: "A",
    title: "残像",
    note: "作品を残し、右下に浮かぶ二つの窓がゆっくり重なります。",
  },
  {
    id: "orbit",
    label: "B",
    title: "光の軌跡",
    note: "細い光が画面の縁を巡り、右下の印に戻ります。",
  },
  {
    id: "iris",
    label: "C",
    title: "幕間",
    note: "作品が暗くなり、中央の印を囲む幾何学模様に移ります。",
  },
  {
    id: "stars",
    label: "D",
    title: "星群",
    note: "星の川から光の粒が集まり、星座を結んではほどけます。",
  },
  {
    id: "contours",
    label: "E",
    title: "等高線",
    note: "重なる線が尾根を描き、波のように地形が移り変わります。",
  },
] as const;
