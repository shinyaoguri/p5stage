/**
 * 手元の開発サーバに置くサンプル作品の定義 (`npm run seed:samples`)。
 *
 * 実装済みの機能 (派生と系譜・ライセンスの継承・タグ・履歴・いいね・人気順・閲覧数・
 * 限定公開・凍結・クラス) を画面で確かめられるよう、**どの作品がどの機能の材料か**を
 * ここで決める。作品のコードは `sketches/` に置き、版ごとに 1 ファイルにする。
 *
 * 作者はすべて架空の人。本物の GitHub に実在しない Gist を指すので、サンプルからの
 * 派生は開発サーバを偽 GitHub に繋いだデモモードでだけ通る (`npm run dev:github` —
 * docs/development.md の「サンプル作品」/ ADR 0050)。サンプルは架空の作者の持ち物なので、
 * サンプルそのものへの保存はどちらでもできない。
 */

/** ライセンス (`apps/web/src/lib/sketches/license.ts` の `LICENSES` と同じ値)。 */
export type SampleLicense =
  "CC-BY-SA-4.0" | "CC-BY-4.0" | "CC-BY-NC-SA-4.0" | "CC0-1.0" | "MIT";

export interface SampleUser {
  /** GitHub の数値 ID の代わり。E2E の種 (424242 など) と重ならない帯にする。 */
  readonly id: number;
  /** 実在のアカウントと重なりにくい名前にする (作者ページが github.com へリンクする)。 */
  readonly login: string;
}

export interface SampleVersion {
  /** `sketches/` の下のファイル名。 */
  readonly file: string;
  /** この版を保存したのが何日前か。 */
  readonly daysAgo: number;
}

export interface SampleSketch {
  /** 作品 ID (16 文字)。消すときの目印に `Sample` で始める。 */
  readonly id: string;
  /** 1 始まりの通し番号。Gist ID とリビジョンはここから作る。 */
  readonly number: number;
  readonly owner: string;
  readonly title: string;
  readonly description: string;
  readonly visibility: "public" | "unlisted";
  readonly license: SampleLicense | null;
  readonly tags: readonly string[];
  /** 古い順。最後が今の版。 */
  readonly versions: readonly SampleVersion[];
  /** 派生元。親の**どの版**から派生したかも持つ (系譜の表示に使う)。 */
  readonly forkedFrom?: { readonly id: string; readonly version: number };
  /** いいねを付けた人 (login)。 */
  readonly likedBy: readonly string[];
  /** 閲覧数の合計。直近 14 日に散らして置く。 */
  readonly views: number;
  /** 元の Gist が GitHub 側で消された (凍結した) 作品にする。 */
  readonly frozen?: boolean;
}

export const SAMPLE_USERS: readonly SampleUser[] = [
  { id: 9_100_001, login: "p5stage-sample-hana" },
  { id: 9_100_002, login: "p5stage-sample-ken" },
  { id: 9_100_003, login: "p5stage-sample-mio" },
  { id: 9_100_004, login: "p5stage-sample-sora" },
];

export const SAMPLE_SKETCHES: readonly SampleSketch[] = [
  // ── 派生の系譜: 親 → 子 → 孫、限定公開の派生。親が CC BY-SA なので子孫は SA に縛られる
  {
    id: "SampleBounce0001",
    number: 1,
    owner: "p5stage-sample-hana",
    title: "跳ねる玉",
    description:
      "壁で跳ね返る玉。1 版目は玉 1 つ、2 版目で 20 個、3 版目で色と残像を足した。履歴から昔の版を開ける。",
    visibility: "public",
    license: "CC-BY-SA-4.0",
    tags: ["physics", "beginner", "animation"],
    versions: [
      { file: "bouncing-ball.v1.js", daysAgo: 75 },
      { file: "bouncing-ball.v2.js", daysAgo: 60 },
      { file: "bouncing-ball.v3.js", daysAgo: 12 },
    ],
    likedBy: [
      "p5stage-sample-ken",
      "p5stage-sample-mio",
      "p5stage-sample-sora",
    ],
    views: 420,
  },
  {
    id: "SampleGravity001",
    number: 2,
    owner: "p5stage-sample-ken",
    title: "跳ねる玉 (重力つき)",
    description:
      "「跳ねる玉」の 2 版目から派生。重力と床での減衰を足した。親が CC BY-SA なのでライセンスも継承。",
    visibility: "public",
    license: "CC-BY-SA-4.0",
    tags: ["physics", "gravity"],
    versions: [{ file: "gravity-balls.js", daysAgo: 40 }],
    forkedFrom: { id: "SampleBounce0001", version: 2 },
    likedBy: ["p5stage-sample-hana", "p5stage-sample-mio"],
    views: 180,
  },
  {
    id: "SampleThrow00001",
    number: 3,
    owner: "p5stage-sample-mio",
    title: "Throw the balls",
    description:
      "Drag and throw. 重力つきの跳ねる玉をマウスでつかんで投げられるようにした (派生の派生)。",
    visibility: "public",
    license: "CC-BY-SA-4.0",
    tags: ["physics", "interactive"],
    versions: [{ file: "throw-balls.js", daysAgo: 9 }],
    forkedFrom: { id: "SampleGravity001", version: 1 },
    likedBy: ["p5stage-sample-hana"],
    views: 95,
  },
  {
    id: "SampleSquares001",
    number: 4,
    owner: "p5stage-sample-sora",
    title: "跳ねる四角 (限定公開)",
    description:
      "限定公開の派生。一覧・検索・親の派生の棚には出ず、URL を知っている人だけが開ける。",
    visibility: "unlisted",
    license: "CC-BY-SA-4.0",
    tags: ["physics"],
    versions: [{ file: "bouncing-squares.js", daysAgo: 20 }],
    forkedFrom: { id: "SampleBounce0001", version: 3 },
    likedBy: [],
    views: 12,
  },

  // ── 縛りの無い親 (CC BY) からの派生は、子が別のライセンスを選べる
  {
    id: "SamplePolygons01",
    number: 5,
    owner: "p5stage-sample-mio",
    title: "回る多角形",
    description: "角の数が違う多角形を同心で互い違いに回す。",
    visibility: "public",
    license: "CC-BY-4.0",
    tags: ["geometry", "animation"],
    versions: [{ file: "rotating-polygons.js", daysAgo: 30 }],
    likedBy: ["p5stage-sample-ken", "p5stage-sample-sora"],
    views: 260,
  },
  {
    id: "SampleBloom00001",
    number: 6,
    owner: "p5stage-sample-hana",
    title: "多角形の花",
    description:
      "「回る多角形」のアレンジ。親が CC BY なので、派生では MIT を選んだ。",
    visibility: "public",
    license: "MIT",
    tags: ["geometry", "generative"],
    versions: [{ file: "polygon-bloom.js", daysAgo: 3 }],
    forkedFrom: { id: "SamplePolygons01", version: 1 },
    likedBy: ["p5stage-sample-mio"],
    views: 40,
  },

  // ── ノイズ・格子・模様。タグを作品どうしで共有させる
  {
    id: "SampleFlowField1",
    number: 7,
    owner: "p5stage-sample-hana",
    title: "Noise flow field",
    description:
      "Perlin ノイズの向きに沿って点を流す。2 版目で時間変化と色を足した。",
    visibility: "public",
    license: "CC0-1.0",
    tags: ["generative", "noise"],
    versions: [
      { file: "flow-field.v1.js", daysAgo: 50 },
      { file: "flow-field.v2.js", daysAgo: 1 },
    ],
    likedBy: [
      "p5stage-sample-ken",
      "p5stage-sample-mio",
      "p5stage-sample-sora",
    ],
    views: 610,
  },
  {
    id: "SampleMountains1",
    number: 8,
    owner: "p5stage-sample-ken",
    title: "ノイズの山並み",
    description: "ノイズで作った稜線を奥から手前へ重ねる。",
    visibility: "public",
    license: "MIT",
    tags: ["noise", "landscape"],
    versions: [{ file: "noise-mountains.js", daysAgo: 25 }],
    likedBy: ["p5stage-sample-hana"],
    views: 150,
  },
  {
    id: "SampleGridWave01",
    number: 9,
    owner: "p5stage-sample-mio",
    title: "格子の波",
    description:
      "中心からの距離で円の大きさを揺らす。2 版目で波の中心がマウスに付いて来る。",
    visibility: "public",
    license: "CC-BY-NC-SA-4.0",
    tags: ["geometry", "generative", "interactive"],
    versions: [
      { file: "grid-wave.v1.js", daysAgo: 45 },
      { file: "grid-wave.v2.js", daysAgo: 6 },
    ],
    likedBy: ["p5stage-sample-sora"],
    views: 230,
  },
  {
    id: "SampleTenPrint01",
    number: 10,
    owner: "p5stage-sample-hana",
    title: "10 PRINT",
    description: "斜線を左右どちらかに傾けて敷き詰めるだけの迷路模様。",
    visibility: "public",
    license: "CC0-1.0",
    tags: ["generative", "tiles", "beginner"],
    versions: [{ file: "ten-print.js", daysAgo: 100 }],
    likedBy: [],
    views: 70,
  },

  // ── 操作できるもの・時計 (ライセンス未指定の作品も 1 つ置く)
  {
    id: "SampleMouseTrl01",
    number: 11,
    owner: "p5stage-sample-ken",
    title: "マウスの軌跡",
    description: "動かした跡が少しずつ消えていく。",
    visibility: "public",
    license: "CC-BY-NC-SA-4.0",
    tags: ["interactive"],
    versions: [{ file: "mouse-trail.js", daysAgo: 15 }],
    likedBy: ["p5stage-sample-mio"],
    views: 88,
  },
  {
    id: "SampleFireworks1",
    number: 12,
    owner: "p5stage-sample-sora",
    title: "Fireworks",
    description: "クリックした場所で花火が弾ける。放っておいても勝手に上がる。",
    visibility: "public",
    license: "CC-BY-4.0",
    tags: ["particles", "interactive"],
    versions: [{ file: "fireworks.js", daysAgo: 0 }],
    likedBy: ["p5stage-sample-hana", "p5stage-sample-ken"],
    views: 64,
  },
  {
    id: "SampleClock00001",
    number: 13,
    owner: "p5stage-sample-sora",
    title: "アナログ時計",
    description:
      "hour() / minute() / second() で針を回す。スタジオの主催のピックとして置いてある。ライセンスは未指定。",
    visibility: "public",
    license: null,
    tags: ["clock", "beginner"],
    versions: [{ file: "analog-clock.js", daysAgo: 35 }],
    likedBy: ["p5stage-sample-hana", "p5stage-sample-mio"],
    views: 300,
  },

  // ── 凍結: 一覧には出ないが、作品ページは最後の版を配り続ける
  {
    id: "SampleFrozen0001",
    number: 14,
    owner: "p5stage-sample-ken",
    title: "消えた Gist の作品",
    description: "元の Gist が GitHub 側で消された (凍結した) 作品の見本。",
    visibility: "public",
    license: "MIT",
    tags: ["beginner"],
    versions: [{ file: "lost-gist.js", daysAgo: 80 }],
    likedBy: [],
    views: 20,
    frozen: true,
  },
];

/** スタジオ (主催 1 人・メンバー 3 人)。招待 URL を踏めば、ログインした自分もメンバーとして入れる。 */
export const SAMPLE_STUDIO = {
  /**
   * クラスの頃からの ID。手元の DB ではマイグレーション 0028 がこの行をスタジオへ
   * 移すので、ID を変えると入れ直しで同じサンプルが 2 つ並ぶ。
   */
  id: "SampleClass00001",
  owner: "p5stage-sample-sora",
  title: "メディアアート演習 (サンプル)",
  description: "2026 後期\np5.js で動く絵を作る演習。サンプルのスタジオです。",
  /** 24 文字 (`apps/web/src/lib/studios/id.ts` の `INVITE_TOKEN_LENGTH`)。 */
  inviteToken: "sample-invite-token-0001",
  members: ["p5stage-sample-hana", "p5stage-sample-ken", "p5stage-sample-mio"],
  collections: [
    {
      id: "SampleCollect001",
      title: "第 1 回: 動く図形",
      description: "draw() の中で図形を動かす。",
      /** 締切が何日前か (負なら先)。null は締切なし。 */
      deadlineDaysAgo: 14 as number | null,
      draft: false,
      items: [
        // ピックは主催が置く。entry は作品の作者が出す。
        { sketch: "SampleClock00001", kind: "pick", daysAgo: 30 },
        { sketch: "SampleBounce0001", kind: "entry", daysAgo: 12 },
        { sketch: "SamplePolygons01", kind: "entry", daysAgo: 28 },
      ],
    },
    {
      id: "SampleCollect002",
      title: "第 2 回: ノイズ",
      description: "noise() で自然な揺らぎを作る。",
      deadlineDaysAgo: -7,
      draft: false,
      items: [
        { sketch: "SampleMountains1", kind: "entry", daysAgo: 2 },
        { sketch: "SampleFlowField1", kind: "entry", daysAgo: 1 },
      ],
    },
    {
      id: "SampleCollect003",
      title: "第 3 回: 操作 (準備中)",
      description:
        "マウスやキーで絵を動かす。準備中なのでメンバーには見えない。",
      deadlineDaysAgo: null,
      draft: true,
      items: [],
    },
  ],
} as const;
