/**
 * 出現の動きの時刻表 (ADR 0064 追記「動き」の表の 1 行目)。
 *
 * サイトで重ねて出すもの (メニュー・ダイアログ) は「十字 → 線 → 中身」の 1 つの形で現れる。
 * 四隅の十字が打たれ、枠の線が伸び、地が敷かれ、中身が項目ごとに出る。
 *
 * **値の正本は ADR の表**で、ここはその写し。長さの単位と緩急は `styles/tokens.css` の
 * `--dur-*` / `--ease-out` と同じ値で、一致は `test/appear-schedule.test.ts` が縛る
 * (WAAPI には CSS の変数を渡せないので、TS 側にも値を持つ)。
 *
 * DOM に触れない純ロジック。再生は `scripts/ui/appear.ts` が受け持つ。
 */

/** 緩急 (`--ease-out`)。弾ませない。不透明度だけの変化には使わず等速にする。 */
export const EASE_OUT = "cubic-bezier(0.2, 0, 0, 1)";

/** 長さの単位 (ms)。tokens.css の `--dur-cross` / `--dur-line` / `--dur-fade` / `--dur-stagger`。 */
export const DUR_CROSS = 240;
export const DUR_LINE = 480;
export const DUR_FADE = 320;
export const DUR_STAGGER = 80;

/**
 * 表の区間 (ms)。上の単位で組める所は組み、組めない所 (右と下の線・中身の始まり) は
 * 表の値をそのまま持つ。
 */
const LINE_EARLY = { start: 0, end: DUR_LINE } as const;
const LINE_LATE = { start: 240, end: 640 } as const;
const GROUND = { start: DUR_FADE, end: DUR_FADE * 2 } as const;
const ITEM_START = 560;

/**
 * ダイアログの倍率 (#471)。答えを早く求める問い (削除・同意) で待たせないよう、
 * ダイアログは表の全体を半分の長さで出す (中身が 1 項目で 440ms)。
 */
export const DIALOG_RATE = 0.5;

/**
 * メニューが出揃うまでの長さ (ms、#499)。倍率ではなく**全体の長さを固定**する —
 * 倍率だと項目が増えるほど延び、等倍では項目の多いメニュー (アカウント) で 1.5 秒ほど
 * 待たされた。メニューはダイアログより頻繁に開くので、項目数によらず 200ms で出揃わせる。
 * 時刻表は `menuSchedule` (開閉ボタンの側から描く — ADR 0154)。
 */
export const MENU_DURATION = 200;

/** 十字の並び。左上から時計回りに打つ。 */
export const CORNERS = [
  "top-left",
  "top-right",
  "bottom-right",
  "bottom-left",
] as const;
export type Corner = (typeof CORNERS)[number];

/** 枠の線。上と左が先に、右と下が後から伸びる。 */
export const SIDES = ["top", "left", "right", "bottom"] as const;
export type Side = (typeof SIDES)[number];

/** 何を動かすか。`item` は中身の何番目か (0 始まり)。 */
export type AppearPart =
  | { readonly kind: "cross"; readonly corner: Corner }
  | { readonly kind: "line"; readonly side: Side }
  | { readonly kind: "ground" }
  | { readonly kind: "item"; readonly index: number };

/**
 * 1 つの部品の出番。`easing` は形の変化 (伸びる・縮む) に掛け、不透明度は常に等速。
 *
 * `reverse` の線は終点の側から伸びる。線の座標 (`lib/ui/frame-geometry.ts`) は上と下が
 * 左 → 右、左と右が上 → 下に引いてあるので、右から伸ばす上と下の線に付ける (`menuSchedule`)。
 */
export interface AppearStep {
  readonly part: AppearPart;
  readonly delay: number;
  readonly duration: number;
  readonly easing: string;
  readonly reverse?: boolean;
}

export interface AppearScheduleOptions {
  /** 表のすべての時刻に掛ける倍率 (既定 1)。ダイアログは `DIALOG_RATE`。 */
  readonly rate?: number;
}

/**
 * 中身が `itemCount` 項目のときの時刻表 (ダイアログなど。メニューは `menuSchedule`)。
 *
 * | 部品 | 区間 |
 * |---|---|
 * | 十字 | 0〜480ms (角ごとに 80ms ずらした 240ms) |
 * | 上と左の線 | 0〜480ms |
 * | 右と下の線 | 240〜640ms |
 * | 地 | 320〜640ms (不透明度) |
 * | 中身 | 560ms から項目ごとに 80ms ずらして各 320ms (不透明度) |
 *
 * 全体は 880ms (中身が 1 項目のとき) で、1 項目増えるごとに 80ms 延びる。
 * 中身が 0 項目でも枠と地は同じ時刻で出る。`rate` を渡すと、すべての時刻に掛ける
 * (並びと緩急は変わらない)。
 */
export function appearSchedule(
  itemCount: number,
  options: AppearScheduleOptions = {}
): AppearStep[] {
  const steps: AppearStep[] = [];

  CORNERS.forEach((corner, i) => {
    steps.push({
      part: { kind: "cross", corner },
      delay: DUR_STAGGER * i,
      duration: DUR_CROSS,
      easing: EASE_OUT,
    });
  });

  for (const side of SIDES) {
    const span = side === "right" || side === "bottom" ? LINE_LATE : LINE_EARLY;
    steps.push({
      part: { kind: "line", side },
      delay: span.start,
      duration: span.end - span.start,
      easing: EASE_OUT,
    });
  }

  steps.push({
    part: { kind: "ground" },
    delay: GROUND.start,
    duration: GROUND.end - GROUND.start,
    easing: "linear",
  });

  for (let index = 0; index < itemCount; index++) {
    steps.push({
      part: { kind: "item", index },
      delay: ITEM_START + DUR_STAGGER * index,
      duration: DUR_FADE,
      easing: "linear",
    });
  }

  return scaled(steps, options.rate ?? 1);
}

/**
 * メニューの表の区間 (ms)。起点 (右上) の側の線が先、反対の側の線が後。
 * 面 (地) と中身の始まりは `appearSchedule` と同じ。
 */
const MENU_LINE_NEAR = { start: 0, end: 400 } as const;
const MENU_LINE_FAR = { start: 240, end: 640 } as const;
/** 十字が出始める時刻。起点は 0、線が届く角はその手前、最後の角 (左下) は線が閉じる頃。 */
const MENU_CROSS_START: Readonly<Record<Corner, number>> = {
  "top-right": 0,
  "top-left": 320,
  "bottom-right": 320,
  "bottom-left": 560,
};
const MENU_LINES: ReadonlyArray<{
  readonly side: Side;
  readonly span: { readonly start: number; readonly end: number };
  readonly reverse: boolean;
}> = [
  { side: "top", span: MENU_LINE_NEAR, reverse: true },
  { side: "right", span: MENU_LINE_NEAR, reverse: false },
  { side: "left", span: MENU_LINE_FAR, reverse: false },
  { side: "bottom", span: MENU_LINE_FAR, reverse: true },
];

/**
 * メニューの時刻表 (ADR 0154、#402 で選んだ案 B)。
 *
 * **開閉ボタンの側 (右上) を起点に描く**。右上の十字が打たれ、上と右の線がその角から伸び、
 * 残りの線 (左と下) が後を追って左下で閉じる。角の十字は線が届く頃に出る。そのあと面と
 * 中身が出る (線 → 面 → 文字)。
 *
 * 全体は項目数によらず `MENU_DURATION` (200ms) に収める (#499)。
 */
export function menuSchedule(itemCount: number): AppearStep[] {
  const steps: AppearStep[] = [];

  for (const corner of CORNERS) {
    steps.push({
      part: { kind: "cross", corner },
      delay: MENU_CROSS_START[corner],
      duration: DUR_CROSS,
      easing: EASE_OUT,
    });
  }

  for (const { side, span, reverse } of MENU_LINES) {
    steps.push({
      part: { kind: "line", side },
      delay: span.start,
      duration: span.end - span.start,
      easing: EASE_OUT,
      ...(reverse ? { reverse } : {}),
    });
  }

  steps.push({
    part: { kind: "ground" },
    delay: GROUND.start,
    duration: GROUND.end - GROUND.start,
    easing: "linear",
  });

  for (let index = 0; index < itemCount; index++) {
    steps.push({
      part: { kind: "item", index },
      delay: ITEM_START + DUR_STAGGER * index,
      duration: DUR_FADE,
      easing: "linear",
    });
  }

  return scaled(steps, MENU_DURATION / appearDuration(steps));
}

/** すべての時刻に倍率を掛ける (並びと緩急は変えない)。 */
function scaled(steps: AppearStep[], rate: number): AppearStep[] {
  if (rate === 1) return steps;
  return steps.map((step) => ({
    ...step,
    delay: step.delay * rate,
    duration: step.duration * rate,
  }));
}

/** 時刻表の全体の長さ (最後の部品が出終わる時刻)。 */
export function appearDuration(steps: readonly AppearStep[]): number {
  return steps.reduce(
    (end, step) => Math.max(end, step.delay + step.duration),
    0
  );
}
