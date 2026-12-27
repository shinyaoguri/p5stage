/** 会場から作る画面の、プロジェクタの光を物の角に合わせる手順 (#1449)。 */

import { defineMessages } from "./messages";

export const venueLightMessages = defineMessages(
  {
    stepConnect: "Connect and project",
    stepAlign: "Match the corners",
    stepCheck: "Check the outlines",
    connectNote:
      "Open a window for each projector and send it there. Its number appears at the venue.",
    projectorSide: "On the projector",
    keystone: "Turn off automatic keystone correction",
    still: "Set the zoom and position, then don't move it",
    fullscreen: "Double-click the window to fill the screen",
    notThere:
      "Not at the venue? Go on and enter the sizes of walls and boxes first. You can match the light later.",
    readScreens: "Choose from connected screens",
    readNote: "Your browser will ask to see your screens.",
    readNone:
      "No other screen found. Connect it, and extend the desktop instead of mirroring.",
    readDenied:
      "The browser didn't allow it. Move the window to the projector yourself.",
    output: (n: number) => `Projector ${n}`,
    screen: "Screen",
    moveYourself: "Move the window yourself",
    project: "Project",
    stop: "Stop",
    dark: "Not projecting",
    small: "Projecting in a window. Double-click it to fill the screen.",
    lit: (size: string) => `Projecting (${size})`,
    blocked: "The browser blocked the window. Allow pop-ups for this site.",
    windowTitle: (n: number) => `Projector ${n}`,
    curved: "Projecting onto curved or irregular shapes?",
    curvedLink: "Build them in the stage editor",
    alignNote:
      "Choose what you light, move the numbers onto its real corners, and enter its size. The positions are worked out for you.",
    picture: "Picture being projected",
    pictureNote: "Drag a number here, and the light at the venue moves too.",
    model: "Positions so far",
    things: "What you light",
    addWall: "Add a wall",
    addBox: "Add a box",
    wall: (n: number) => `Wall ${n}`,
    box: (n: number) => `Box ${n}`,
    display: (n: number) => `Display ${n}`,
    matched: (n: number) => `${n} matched`,
    unmatched: "Not matched",
    corners: (n: number) => `Corners lit by projector ${n}`,
    corner: (n: number) => `Corner ${n}`,
    cornerSet: (n: number) => `Corner ${n}, matched`,
    fits: "It's on the corner",
    clear: "Don't use this corner",
    keys: "Arrow keys move 1 px, or 10 px with Shift. Enter goes to the next corner, and B turns the light off.",
    skip: "Skip corners that are hidden or that the light doesn't reach.",
    size: "Measured size (cm)",
    width: "Width",
    height: "Height",
    depth: "Depth",
    base: "Above the floor",
    name: "Name",
    remove: "Remove",
    displayNote:
      "Match its corners too if you want the displays and projectors in the same space.",
    lens: "If you know the throw ratio",
    lensNote:
      "Enter the value from the manual. With a zoom lens, leave it empty unless the zoom is at one end.",
    throwRatio: "Throw ratio",
    addFirst: "Add the wall or box you light.",
    matchFirst: "Move the numbers onto the corners.",
    needSize: (name: string) => `Enter the measured size of ${name}.`,
    few: (n: number) =>
      `Match ${n} more ${n === 1 ? "corner" : "corners"} to work out the positions.`,
    apart: (n: number) =>
      `Light something that another projector also lights with projector ${n}, so their positions can be related.`,
    loose:
      "The positions can't be settled yet. Match corners at other depths or heights, or enter the throw ratio.",
    mismatch:
      "The corners don't line up. Check the corner numbers and the measured sizes.",
    solved: (px: string) =>
      `Positions found. The corners are off by ${px} px on average.`,
    vague: (n: number) =>
      `The picture lines up, but the distance to projector ${n} is a guess. Enter the throw ratio, or match something at another depth.`,
    waiting: (names: string) => `Not matched yet: ${names}`,
    checkNote:
      "Project the outlines onto the real objects, and see whether they also line up at the corners you didn't match.",
    checkOff:
      "If they're off, match the corners again or check the measured sizes.",
    checkNone:
      "Nothing to show yet. Match the light to the corners to see the outlines.",
    next: "Next",
    back: "Back",
    unsized: "Enter the size of a wall or box to save",
  },
  {
    stepConnect: "つないで映す",
    stepAlign: "物の角に合わせる",
    stepCheck: "輪郭で確かめる",
    connectNote:
      "プロジェクタごとに窓を開いて、そのプロジェクタへ出します。会場に番号が映ります。",
    projectorSide: "プロジェクタの側で",
    keystone: "自動台形補正を切る",
    still: "ズームと置き場所を決めて、動かさない",
    fullscreen: "窓をダブルクリックして、画面いっぱいにする",
    notThere:
      "会場にいないときは、このまま進んで壁や箱の大きさを先に入れられます。光は後で合わせます。",
    readScreens: "つないだ画面から選ぶ",
    readNote: "ブラウザが、画面の一覧を見てよいか尋ねます。",
    readNone:
      "ほかの画面が見つかりません。つないで、複製ではなく拡張して表示してください。",
    readDenied:
      "ブラウザが許可しませんでした。開いた窓を、自分でプロジェクタへ移してください。",
    output: (n) => `プロジェクタ ${n}`,
    screen: "出す画面",
    moveYourself: "自分で窓を移す",
    project: "映す",
    stop: "映すのをやめる",
    dark: "映していません",
    small: "窓で映しています。ダブルクリックで画面いっぱいにします。",
    lit: (size) => `映しています (${size})`,
    blocked:
      "ブラウザが窓を開くのを止めました。このサイトのポップアップを許可してください。",
    windowTitle: (n) => `プロジェクタ ${n}`,
    curved: "曲面や平らでない物に映すときは、",
    curvedLink: "ステージエディタで作る",
    alignNote:
      "映す物を選び、番号を本物の角に重ねて、大きさを入れます。位置は自動で決まります。",
    picture: "映している絵",
    pictureNote: "ここで番号を引くと、会場の光も動きます。",
    model: "今の配置",
    things: "映す物",
    addWall: "壁を足す",
    addBox: "箱を足す",
    wall: (n) => `壁 ${n}`,
    box: (n) => `箱 ${n}`,
    display: (n) => `ディスプレイ ${n}`,
    matched: (n) => `${n} か所を合わせた`,
    unmatched: "まだ合わせていない",
    corners: (n) => `プロジェクタ ${n} で照らす角`,
    corner: (n) => `角 ${n}`,
    cornerSet: (n) => `角 ${n} (合わせた)`,
    fits: "角に重なった",
    clear: "この角を使わない",
    keys: "矢印キーで 1 px、Shift と一緒に 10 px 動きます。Enter で次の角へ、B で暗くします。",
    skip: "見えない角や、光の届かない角は飛ばせます。",
    size: "測った大きさ (cm)",
    width: "幅",
    height: "高さ",
    depth: "奥行",
    base: "床から",
    name: "名前",
    remove: "消す",
    displayNote:
      "ディスプレイとプロジェクタの位置の関係も要るときは、画面の角にも合わせます。",
    lens: "投射比が分かっているとき",
    lensNote:
      "説明書の値を入れます。ズームの付いたものは、端まで回していなければ空のままにします。",
    throwRatio: "投射比",
    addFirst: "光を当てる壁や箱を足してください。",
    matchFirst: "番号を、本物の角へ動かしてください。",
    needSize: (name) => `${name} の測った大きさを入れてください。`,
    few: (n) => `あと ${n} か所の角を合わせると、位置が決まります。`,
    apart: (n) =>
      `プロジェクタ ${n} でも、ほかのプロジェクタが照らす物の角に合わせてください。台どうしの位置が分かります。`,
    loose:
      "まだ位置が決まりません。奥行きや高さの違う角も合わせるか、投射比を入れてください。",
    mismatch: "角がそろいません。角の番号と、測った大きさを確かめてください。",
    solved: (px) => `位置が決まりました。角のずれは平均 ${px} px です。`,
    vague: (n) =>
      `映る所は合っています。プロジェクタ ${n} までの距離は仮の値です。投射比を入れるか、奥行きの違う物も合わせると決まります。`,
    waiting: (names) => `まだ合わせていない物: ${names}`,
    checkNote:
      "作った形の輪郭を会場に映し、合わせていない角や辺にも重なっているかを見ます。",
    checkOff:
      "ずれていたら、角を合わせ直すか、測った大きさを確かめてください。",
    checkNone: "まだ輪郭がありません。先に、光を物の角に合わせてください。",
    next: "次へ",
    back: "前へ戻る",
    unsized: "壁や箱の大きさを入れると保存します",
  }
);
