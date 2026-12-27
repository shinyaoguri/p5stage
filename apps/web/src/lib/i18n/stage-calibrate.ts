/** ステージの編集画面で、実物に合わせてプロジェクタの設定を求める欄の文言 (#1122)。 */

import { defineMessages } from "./messages";

export const stageCalibrateMessages = defineMessages(
  {
    title: "Match on site",
    prepare:
      "On the projector, turn off automatic keystone and lock the zoom. Move the test window to the projector and double-click it to go full screen.",
    open: "Open the test window",
    close: "Close the test window",
    blocked: "The browser blocked the window. Allow pop-ups, then try again.",
    windowTitle: (n: number) => `Test pattern · projector ${n}`,
    closed: "The test window is closed.",
    fits: (size: string) => `The window shows all ${size} pixels.`,
    differs: (shown: string, size: string) =>
      `The window is ${shown} pixels, but this projector is set to ${size}. Go full screen, or check the resolution and display scaling.`,
    pattern: "Test pattern",
    cross: "Crosshair",
    outline: "Model outline",
    grid: "Grid",
    black: "Black",
    lens: "Lens",
    lensFind: "Find the lens values too (6+ points)",
    lensKeep: "Keep the current lens values (4+ points)",
    points: "Points to match",
    point: (n: number) => `Point ${n}: on the model`,
    screen: (n: number) => `Point ${n}: crosshair position`,
    screenNote:
      "Drag in the test window, or use the arrow keys (Shift for 10 px). Press Enter when the crosshair is on the same place, or B to black out.",
    nudge: "Move with the arrow keys",
    set: "It's on the spot",
    unset: "Not matched",
    noPlace: "Choose a point on the model",
    matched: "Matched",
    stale: "Measured again",
    recheck:
      "The model changed at some points after you matched them. Check their corners and crosshairs again.",
    off: (px: string) => `Off by ${px} px`,
    add: "Add a point",
    remove: "Delete this point",
    pick: "Pick on the model",
    few: (need: number) =>
      `Match ${need} more ${need === 1 ? "point" : "points"}. Choose ones spread out across the picture and in depth.`,
    line: "The points are in a line. Add one off the line.",
    flat: "All the points are on one flat surface, so the lens values can't be found. Add a corner of something in front, or keep the current lens values.",
    twofold:
      "Two positions fit these points almost equally well. Add a point in front of or behind the others.",
    mismatch:
      "No setting fits these points. Check that each crosshair is on the right corner, and that keystone is off.",
    suspect: (n: number) =>
      `Point ${n} doesn't agree with the others. Check its corner and measurement again.`,
    result: (rms: string, spread: string) =>
      `RMS error ${rms} px. Elsewhere, the picture may be off by about ${spread} px.`,
    weak: "The picture may be well off away from these points. Add points near the edges and at other depths.",
    position: (axes: string[]) => `Position ${axes.join(", ")}\u00a0m`,
    rotation: (axes: string[]) => `Rotation ${axes.join(", ")}`,
    optics: (ratio: string, shift: string) =>
      `Throw ratio ${ratio}, vertical shift ${shift}`,
    outlineNote:
      "Show the model outline to check edges you didn't use before you apply it.",
    apply: "Use these settings",
    applied: "Using these settings",
    undo: "Go back to the settings before matching",
  },
  {
    title: "会場で合わせる",
    prepare:
      "プロジェクタの自動台形補正を切り、ズームを固定します。テスト図形の窓をプロジェクタへ動かし、ダブルクリックで全画面にします。",
    open: "テスト図形の窓を開く",
    close: "テスト図形の窓を閉じる",
    blocked:
      "ブラウザが窓を止めました。ポップアップを許可してから、もう一度開いてください。",
    windowTitle: (n) => `テスト図形 · プロジェクタ ${n}`,
    closed: "テスト図形の窓は閉じています。",
    fits: (size) => `窓に ${size} の画素がそのまま映っています。`,
    differs: (shown, size) =>
      `窓は ${shown} 画素ですが、このプロジェクタの設定は ${size} です。全画面にするか、解像度と表示倍率を確かめてください。`,
    pattern: "映す図形",
    cross: "十字",
    outline: "模型の輪郭",
    grid: "格子",
    black: "黒",
    lens: "レンズ",
    lensFind: "レンズの値も求める（6点から）",
    lensKeep: "今のレンズの値を使う（4点から）",
    points: "合わせる点",
    point: (n) => `点${n} 模型の点`,
    screen: (n) => `点${n} 十字の位置`,
    screenNote:
      "テスト図形の窓でドラッグするか、矢印キーで動かします（Shift で 10 px ずつ）。実物の同じ所に重なったら Enter、暗くするときは B を押します。",
    nudge: "矢印キーで動かす",
    set: "ここで合っている",
    unset: "合わせていない",
    noPlace: "模型の点を選ぶ",
    stale: "模型が変わった",
    recheck:
      "合わせた後で模型が変わった点があります。角と十字をもう一度確かめてください。",
    matched: "合わせた",
    off: (px) => `ずれ ${px} px`,
    add: "点を足す",
    remove: "この点を削除",
    pick: "模型から選ぶ",
    few: (need) =>
      `あと${need}点合わせてください。画面の上下左右と奥行きに散らばる点を選びます。`,
    line: "点が一直線に並んでいます。線から離れた点を足してください。",
    flat: "点が1枚の平らな面に偏っているので、レンズの値が決まりません。手前の物の角を足すか、今のレンズの値を使ってください。",
    twofold:
      "ほとんど同じに合う置き方が2つあります。ほかの点より手前か奥の点を足してください。",
    mismatch:
      "どの設定でも合いません。十字を合わせた角の取り違えと、台形補正が切れているかを確かめてください。",
    suspect: (n) =>
      `点${n}だけが、ほかの点と合いません。角の取り違えと採寸を確かめてください。`,
    result: (rms, spread) =>
      `ずれの RMS ${rms} px。ほかの所では、約 ${spread} px ずれることがあります。`,
    weak: "合わせた点から離れた所で、大きくずれることがあります。画面の端のほうと、奥行きの違う所の点を足してください。",
    position: (axes) => `位置 ${axes.join("、")}\u00a0m`,
    rotation: (axes) => `向き ${axes.join("、")}`,
    optics: (ratio, shift) => `投射比 ${ratio}、縦シフト ${shift}`,
    outlineNote:
      "決める前に模型の輪郭を映し、合わせるのに使っていない角や辺も確かめてください。",
    apply: "この設定にする",
    applied: "この設定にしてあります",
    undo: "合わせる前の設定に戻す",
  }
);
