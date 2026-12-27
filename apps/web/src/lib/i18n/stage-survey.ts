/** ステージの編集画面で、測った距離や採寸点から位置を求める欄の文言 (#1314)。 */

import { defineMessages } from "./messages";

const more = (count: number): string =>
  `${count} more ${count === 1 ? "point" : "points"}`;

export const stageSurveyMessages = defineMessages(
  {
    // 測る所
    modelOrigin: "Model origin",
    center: "Center",
    corner: (front: boolean | null, left: boolean, bottom: boolean) => {
      const name = [
        ...(front === null ? [] : [front ? "front" : "back"]),
        bottom ? "bottom" : "top",
        left ? "left" : "right",
        "corner",
      ].join(" ");
      return name.charAt(0).toUpperCase() + name.slice(1);
    },
    vertex: (n: number, end: number) =>
      end === 0 ? `Corner ${n}` : `${end < 0 ? "Bottom" : "Top"} corner ${n}`,
    picked: "Picked on the model",
    // 距離から
    fromDistances: "Position from distances",
    needPoints:
      "Add reference points with “Add” to set a position from measured distances.",
    measuredAt: "Measured to",
    pick: "Pick on the model",
    place: "Place here",
    placed: "Already here",
    candidate: (n: number) => `Option ${n}`,
    candidates: "Possible positions",
    distances: "Straight distance from each reference point",
    floorHeight: "Height above the floor",
    ifKnown: "If you know it",
    height: (metres: string, below: boolean) =>
      `${metres}\u00a0m ${below ? "below" : "above"} the floor`,
    atPlace: (x: string, z: string, height: string) =>
      `X ${x}, Z ${z}\u00a0m, ${height}`,
    along: (
      from: string,
      to: string,
      ahead: string,
      behind: boolean,
      side: string,
      right: boolean,
      height: string
    ) =>
      `${ahead}\u00a0m from ${from} ${behind ? "away from" : "toward"} ${to}, ${side}\u00a0m to the ${right ? "right" : "left"}, ${height}`,
    badDistance: (max: number) =>
      `Distances must be more than 0 and up to ${max} m (3,000 mm is 3).`,
    badHeight: (max: number) => `Height must be −${max} to ${max} m.`,
    misses: (list: string[]) =>
      `Difference from your measurements: ${list.join(", ")}`,
    twoPlaces:
      "Two positions fit. Compare options 1 and 2 in the model and choose the real one. A point off the line or plane of the others settles it.",
    spread: (millimetres: number) => `Position error: about ${millimetres} mm`,
    noSpare:
      "There's no extra distance to catch a measuring mistake. Measure from one more point to check.",
    wideSpread:
      "The position error is large. Add a point in another direction, or measure again.",
    howTo:
      "Fill in only what you measured: two points if you know the height, three if not.",
    fewDistances: (need: number, height: boolean, add: boolean) =>
      [
        `Measure from ${more(need)} to find the position.`,
        height ? "Entering the height saves one point." : "",
        add ? "Add reference points with “Add”." : "",
      ]
        .filter(Boolean)
        .join(" "),
    distancesInLine:
      "The points are in a line, so the position can't be found. Add a point off the line, or enter the height.",
    distancesAbove:
      "The points are right above each other, so the position can't be found. Add one farther to the side.",
    distancesConflict:
      "No position fits these distances. Check the distances, reference points, and height, then measure again.",
    // 採寸点から
    fromMarks: "Match measured points",
    turn: "Rotation",
    turnFixed: "Keep rotation",
    turnLevel: "Turn level",
    turnFree: "Turn freely",
    turnNeeds: (name: string, points: number) =>
      `${name} (${points}+ ${points === 1 ? "point" : "points"})`,
    marks: "Match points",
    addMark: "Add a match point",
    removeMark: "Delete this match point",
    choose: "Choose",
    modelPoint: "Point on the model",
    modelPointOf: (n: number) => `Match point ${n}: on the model`,
    offset: "Offset from there",
    right: "Right",
    up: "Up",
    forward: "Front",
    realPoint: "How to enter the real position",
    realPointOf: (n: number) => `Match point ${n}: real position`,
    enterPlace: "Enter coordinates",
    enterDistance: "Find from distances to reference points",
    measuredFrom: "Measured from",
    from: "From",
    origin: "Stage origin",
    apply: "Apply position",
    applied: "Already in this position",
    choosePoint: "Choose a point on the model",
    checkOffset: "Check the offset",
    checkDistance: "Check the distance",
    checkPlace: "Check the coordinates",
    chooseCandidate: "Choose an option",
    undecided: "Position not found yet",
    notMeasured: "Not measured",
    partial: "Incomplete",
    unset: "Not set",
    withOffset: (name: string) => `${name} + offset`,
    off: (distance: string) => `Off by ${distance}`,
    measured: "Measured",
    markTag: (n: string) => `Real ${n}`,
    badMarks: (numbers: number[]) =>
      `Match point ${numbers.join(", ")} has a value that can't be used. Enter lengths in m (3,000 mm is 3).`,
    foundTurn: (axes: string[]) => `Rotation ${axes.join(", ")}`,
    foundPlace: (axes: string[]) => `Position ${axes.join(", ")}\u00a0m`,
    oneMark:
      "One match point can't reveal a measuring mistake. Measure one more to check.",
    fitError: (rms: string, spread: string) =>
      `RMS error ${rms}, uncertainty about ${spread}`,
    upsideDown:
      "This position is upside down. Check the outline in the model, and that left, right, front, and back aren't swapped.",
    sensitive:
      "A small measuring error moves the far end a lot. Add a match point farther away, or measure again.",
    fewMarks: (need: number) =>
      `Measure ${more(need)} to find the position and rotation.`,
    marksHowTo:
      "Pair a point on the model with the same point measured on site. Points you haven't measured aren't used.",
    marksInLine:
      "The match points are in a line, so the rotation can't be found. Add one off the line.",
    marksAbove:
      "The match points are right above each other, so the rotation can't be found. Add one farther to the side.",
    needLevel:
      "It doesn't fit at the current rotation. Choose “Turn level”, or check that the match points aren't swapped.",
    needFree:
      "It doesn't fit while upright. If the real object is tilted, choose “Turn freely”. If not, check the heights and match points.",
    mirrored:
      "The match points are a mirror image of the model. Check that left, right, front, and back aren't swapped.",
    sizeConflict: (a: number, b: number, model: string, real: string) =>
      `The distances between match points don't fit the model. The largest difference is between ${a} and ${b}: ${model}\u00a0m in the model, ${real}\u00a0m measured. Measure again, or check the model's size.`,
    // 採寸から作る
    build: "Build from measurements",
    usePoint: "Use a reference point",
    pointNeeded: "Choose a reference point",
    form: "Shape",
    formWall: "Upright wall",
    formBox: "Box on the floor",
    formPlate: "Tilted panel",
    formOutline: "Flat surface from an outline",
    formColumn: "Platform or pillar from an outline",
    outlineNote:
      "Go around the edge of one flat surface in order. Floors, ceilings, and L shapes work too.",
    columnNote:
      "Go around the bottom in order. It gets sides and a top. For walls without a top, choose “Upright wall”.",
    formNeeds: (name: string, corners: number) =>
      `${name} (${corners}+ points)`,
    wallNote:
      "Any two points along the wall will do. Add corners in order to continue it around bends.",
    boxNote:
      "Measure both ends of one bottom edge. A neighboring corner also sets the depth.",
    plateNote:
      "Measure one corner and the corners on both sides of it. Make it point 2.",
    corners: "Points, in order",
    addCorner: "Add a point",
    removeCorner: "Delete this point",
    earlier: "Move earlier",
    realCorner: (n: number) => `Point ${n}: real position`,
    size: "Size",
    bottom: "Bottom edge height",
    tall: "Height",
    depth: "Depth",
    before: "Extend past point 1",
    after: "Extend past the last point",
    closeLoop: "Join the last point to point 1",
    flipFace: "Switch the lit side",
    flipSide: "Switch the side it sits on",
    create: (count: number) => (count > 1 ? `Create ${count} walls` : "Create"),
    cancel: "Discard",
    needCorners: (need: number) => `Enter ${more(need)} to build this shape.`,
    noPlaceYet: (numbers: number[]) =>
      `Enter the position of point ${numbers.join(", ")}, or delete it.`,
    badCorners: (numbers: number[]) =>
      `Point ${numbers.join(", ")} has a value that can't be used. Enter lengths in m (3,000 mm is 3).`,
    badSize: (max: number) =>
      `Sizes must be more than 0 and up to ${max} m (3,000 mm is 3).`,
    needHeight: "Enter the height.",
    needDepth: "Enter the depth, or add the corner next to point 2.",
    samePlace: (a: number, b: number) =>
      `Points ${a} and ${b} are in the same place. Measure one again, or delete it.`,
    sameAbove: (a: number, b: number) =>
      `Points ${a} and ${b} are right above each other. Measure farther to the side.`,
    cornersInLine:
      "The points are in a line, so there's no surface. Measure one farther off the line.",
    crossing: (a: number, b: number) =>
      `The wall from point ${a} crosses the wall from point ${b}. Check the order of the points and the extensions.`,
    outlineCrossing: (a: number, b: number) =>
      `The edge from point ${a} crosses the edge from point ${b}. Check the order of the points.`,
    flattened: (distance: string) =>
      `Made flat: points move up to ${distance}.`,
    tooMany: (max: number) =>
      `A stage can have up to ${max} objects and room surfaces.`,
    squared: (n: number, distance: string) =>
      `Made square: point ${n} moves ${distance}.`,
    levelled: (distance: string) =>
      `Made level and square: points move up to ${distance}.`,
    notSquare: "That's a large difference. Measure again before you create it.",
    widths: (list: string[]) => `Edges ${list.join(", ")}\u00a0m`,
  },
  {
    modelOrigin: "模型の原点",
    center: "中心",
    corner: (front, left, bottom) =>
      (front === null ? "" : front ? "手前の" : "奥の") +
      (left ? "左" : "右") +
      (bottom ? "下" : "上") +
      "の角",
    vertex: (n, end) => (end === 0 ? "" : end < 0 ? "底の" : "上の") + `角${n}`,
    picked: "模型で選んだ所",
    fromDistances: "距離から位置を求める",
    needPoints:
      "「追加」から基準点を置くと、そこから測った距離で位置を決められます。",
    measuredAt: "測った場所",
    pick: "模型から選ぶ",
    place: "この位置に置く",
    placed: "この位置に置いてあります",
    candidate: (n) => `候補${n}`,
    candidates: "位置の候補",
    distances: "基準点からの直線距離",
    floorHeight: "床からの高さ",
    ifKnown: "わかるときだけ",
    height: (metres, below) => `床から ${metres}\u00a0m${below ? " 下" : ""}`,
    atPlace: (x, z, height) => `X ${x}、Z ${z}\u00a0m、${height}`,
    along: (from, to, ahead, behind, side, right, height) =>
      `${from} から ${to} の${behind ? "逆" : ""}向きに ${ahead}\u00a0m、${right ? "右" : "左"}へ ${side}\u00a0m、${height}`,
    badDistance: (max) =>
      `距離は 0 より大きく ${max} m までで入れてください（3,000 mm は 3）。`,
    badHeight: (max) => `高さは −${max}〜${max} m で入れてください。`,
    misses: (list) => `採寸とのずれ ${list.join("、")}`,
    twoPlaces:
      "当てはまる位置が2つあります。模型の候補1と候補2を見比べて、実物の側を選んでください。測った点の線や面から外れた点を足すと、1つに決まります。",
    spread: (millimetres) => `位置の誤差の目安 約 ${millimetres} mm`,
    noSpare:
      "余分に測った距離がないので、測り違いは見分けられません。確かめるときは、もう1点から測ってください。",
    wideSpread:
      "位置の誤差が大きくなります。別の方向に離れた点を足すか、距離を測り直してください。",
    howTo:
      "測った点だけ入れます。高さがわかれば2点、わからなければ3点から測ってください。",
    fewDistances: (need, height, add) =>
      `位置を決めるには、あと${need}点から測ってください。` +
      (height ? "床からの高さを入れると1点減らせます。" : "") +
      (add ? "基準点は「追加」から増やせます。" : ""),
    distancesInLine:
      "測った点が一直線に並んでいるので、位置が決まりません。線から離れた点を足すか、床からの高さを入れてください。",
    distancesAbove:
      "測った点が真上から見て重なっているので、位置が決まりません。水平に離れた点を足してください。",
    distancesConflict:
      "この距離がそろう位置がありません。距離・基準点の位置・床からの高さを確かめて、測り直してください。",
    fromMarks: "採寸点から位置と向きを求める",
    turn: "回し方",
    turnFixed: "向きを固定",
    turnLevel: "水平に回す",
    turnFree: "自由に回す",
    turnNeeds: (name, points) => `${name}（${points}点から）`,
    marks: "採寸点",
    addMark: "採寸点を足す",
    removeMark: "この採寸点を削除",
    choose: "選んでください",
    modelPoint: "模型の点",
    modelPointOf: (n) => `採寸点${n} 模型の点`,
    offset: "そこからのずれ",
    right: "右",
    up: "上",
    forward: "前",
    realPoint: "実物の位置の入れ方",
    realPointOf: (n) => `採寸点${n} 実物の位置`,
    enterPlace: "座標を入れる",
    enterDistance: "基準点からの距離で求める",
    measuredFrom: "測った基準",
    from: "基準",
    origin: "ステージの原点",
    apply: "配置を適用",
    applied: "この配置に置いてあります",
    choosePoint: "模型の点を選ぶ",
    checkOffset: "ずれを確かめる",
    checkDistance: "距離を確かめる",
    checkPlace: "座標を確かめる",
    chooseCandidate: "候補を選ぶ",
    undecided: "位置が未定",
    notMeasured: "実測なし",
    partial: "入力の途中",
    unset: "未指定",
    withOffset: (name) => `${name}＋ずれ`,
    off: (distance) => `ずれ ${distance}`,
    measured: "実測あり",
    markTag: (n) => `実測${n}`,
    badMarks: (numbers) =>
      `採寸点${numbers.join("・")}に使えない値があります。長さは m で入れてください（3,000 mm は 3）。`,
    foundTurn: (axes) => `向き ${axes.join("、")}`,
    foundPlace: (axes) => `位置 ${axes.join("、")}\u00a0m`,
    oneMark:
      "採寸点が1つなので、測り違いは見分けられません。確かめるときは、もう1点測ってください。",
    fitError: (rms, spread) => `ずれの RMS ${rms}、誤差の目安 約 ${spread}`,
    upsideDown:
      "上下が逆さまになる配置です。採寸点の左右や前後を取り違えていないか、模型の輪郭で確かめてください。",
    sensitive:
      "採寸の小さな誤差で、物の端が大きく動きます。今の採寸点から離れた所を足すか、測り直してください。",
    fewMarks: (need) =>
      `位置と向きを決めるには、あと${need}点の実測が要ります。`,
    marksHowTo:
      "模型の点と、実物の同じ点を測った位置を組にして入れます。実測のない採寸点は使いません。",
    marksInLine:
      "採寸点が一直線に並んでいるので、向きが決まりません。線から離れた点を足してください。",
    marksAbove:
      "採寸点が真上から見て重なっているので、向きが決まりません。水平に離れた点を足してください。",
    needLevel:
      "今の向きのままでは合いません。「水平に回す」を選ぶか、採寸点の取り違えがないか確かめてください。",
    needFree:
      "上下を保ったままでは合いません。実物が傾いているなら「自由に回す」を選び、傾いていなければ、高さと採寸点の取り違えを確かめてください。",
    mirrored:
      "採寸点の並びが、模型を鏡に映した形になっています。左右や前後を取り違えていないか確かめてください。",
    sizeConflict: (a, b, model, real) =>
      `採寸点どうしの距離が模型と合いません。最も違うのは採寸点${a}と採寸点${b}で、模型では ${model}\u00a0m、実測では ${real}\u00a0m です。測り直すか、模型の大きさを確かめてください。`,
    build: "採寸から作る",
    usePoint: "基準点を使う",
    pointNeeded: "基準点を選ぶ",
    form: "作る形",
    formWall: "垂直な壁",
    formBox: "床に置いた箱",
    formPlate: "傾いた板",
    formOutline: "輪郭で囲んだ平らな面",
    formColumn: "輪郭から立てた台・柱",
    outlineNote:
      "1つの平らな面の縁を、順に一周測ります。床や天井、L字型の面にも使えます。",
    columnNote:
      "底の縁を順に一周測ると、側面と上面ができます。上面のない囲いは「垂直な壁」で作ります。",
    formNeeds: (name, corners) => `${name}（${corners}点から）`,
    wallNote:
      "壁の途中でもよいので、離れた2点を測ります。曲がり角を順に足すと、続きの壁になります。",
    boxNote:
      "底の1辺の両端を測ります。隣の角も測ると、奥行きと側が決まります。",
    plateNote: "1つの角と、その両隣の角を測ります。間の角を点2にしてください。",
    corners: "測った点（順番どおり）",
    addCorner: "点を足す",
    removeCorner: "この点を削除",
    earlier: "順番を前へ",
    realCorner: (n) => `点${n} 実物の位置`,
    size: "寸法",
    bottom: "下端の高さ",
    tall: "高さ",
    depth: "奥行き",
    before: "点1から先へ延ばす",
    after: "最後の点から先へ延ばす",
    closeLoop: "最後の点と点1もつなぐ",
    flipFace: "映す側を逆にする",
    flipSide: "置く側を逆にする",
    create: (count) => (count > 1 ? `壁を${count}枚作る` : "この形を作る"),
    cancel: "やめる",
    needCorners: (need) => `この形を作るには、あと${need}点の位置が要ります。`,
    noPlaceYet: (numbers) =>
      `点${numbers.join("・")}の位置を入れるか、点を削除してください。`,
    badCorners: (numbers) =>
      `点${numbers.join("・")}に使えない値があります。長さは m で入れてください（3,000 mm は 3）。`,
    badSize: (max) =>
      `寸法は 0 より大きく ${max} m までで入れてください（3,000 mm は 3）。`,
    needHeight: "高さを入れてください。",
    needDepth: "奥行きを入れるか、点2の隣の角を足してください。",
    samePlace: (a, b) =>
      `点${a}と点${b}が同じ所にあります。どちらかを測り直すか、削除してください。`,
    sameAbove: (a, b) =>
      `点${a}と点${b}が真上から見て重なっています。水平に離れた所を測ってください。`,
    cornersInLine:
      "点が一直線に並んでいるので、面になりません。線から離れた点を測り直してください。",
    crossing: (a, b) =>
      `点${a}から始まる壁と点${b}から始まる壁が交わっています。点の順番と、延ばす長さを確かめてください。`,
    outlineCrossing: (a, b) =>
      `点${a}から始まる辺と点${b}から始まる辺が交わっています。点の順番を確かめてください。`,
    flattened: (distance) => `平らに整えると、点が最大 ${distance} ずれます。`,
    tooMany: (max) => `立体と部屋の面は、合わせて${max}個までです。`,
    squared: (n, distance) => `直角に整えると、点${n}が ${distance} ずれます。`,
    levelled: (distance) =>
      `水平と直角に整えると、点が最大 ${distance} ずれます。`,
    notSquare: "ずれが大きいので、作る前に測り直してください。",
    widths: (list) => `辺の長さ ${list.join("、")}\u00a0m`,
  }
);
