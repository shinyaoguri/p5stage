/**
 * 見本帳の試行「メニューの枠と開閉」(#987) の案 B / C の時刻表。
 *
 * 案 A は今の `appearSchedule` (十字 → 線 → 地 → 中身。左上から時計回り) をそのまま使う。
 * 案 B / C は**開閉ボタンの側 (右上) を起点**にする。右上の十字が打たれ、上と右の線が
 * その角から伸び、残りの線 (左と下) が後を追って左下で閉じる。角の十字は線が届く頃に出る。
 * 面 (地) と中身の時刻は案 A と同じにして、比べるのを「描く順番」だけに絞る。
 *
 * 時刻は `appear-schedule.ts` と同じ単位 (ms) の表で持ち、全体がちょうど `duration` に
 * 収まるよう倍率を掛ける (項目数によらず同じ長さで出揃う — `MENU_DURATION` と同じ作法)。
 * DOM に触れない純ロジック。再生は `menu-motion.astro` が受け持つ。
 *
 * 選んだ案を実装する PR で、このファイルは試行のファイルと一緒に消すか、選んだ形で
 * `lib/ui/appear-schedule.ts` に移す (ADR 0114)。
 */

import {
  DUR_CROSS,
  DUR_FADE,
  DUR_STAGGER,
  EASE_OUT,
  appearDuration,
  type AppearStep,
  type Corner,
  type Side,
} from "../../lib/ui/appear-schedule";

/** 案 B の開く長さ (ms)。案 A (`MENU_DURATION`) と同じ。 */
export const ORIGIN_OPEN_B = 200;
/** 案 C の開く長さ (ms)。B と同じ順番を、少しゆっくり。 */
export const ORIGIN_OPEN_C = 280;

/**
 * 時刻表の 1 行。`reverse` の線は終点 (`to`) の側から伸びる。
 *
 * 線の座標 (`lib/ui/frame-geometry.ts`) は上が左 → 右、下が左 → 右に引いてあるので、
 * 右上から伸ばす上の線と、右下から伸ばす下の線を逆向きにする。
 */
export interface OriginStep extends AppearStep {
  readonly reverse?: boolean;
}

/** 表の区間 (ms)。起点の側の線が先、反対の側の線が後。 */
const LINE_NEAR = { start: 0, end: 400 } as const;
const LINE_FAR = { start: 240, end: 640 } as const;
/** 十字が出始める時刻。起点は 0、線が届く角はその手前、最後の角 (左下) は閉じる頃。 */
const CROSS_START: Readonly<Record<Corner, number>> = {
  "top-right": 0,
  "top-left": 320,
  "bottom-right": 320,
  "bottom-left": 560,
};
/** 線ごとの区間と向き。 */
const LINES: ReadonlyArray<{
  readonly side: Side;
  readonly span: { readonly start: number; readonly end: number };
  readonly reverse: boolean;
}> = [
  { side: "top", span: LINE_NEAR, reverse: true },
  { side: "right", span: LINE_NEAR, reverse: false },
  { side: "left", span: LINE_FAR, reverse: false },
  { side: "bottom", span: LINE_FAR, reverse: true },
];
/** 面と中身は案 A と同じ時刻 (`appear-schedule.ts` の GROUND / ITEM_START)。 */
const GROUND = { start: DUR_FADE, end: DUR_FADE * 2 } as const;
const ITEM_START = 560;

/**
 * 右上を起点にした、中身が `itemCount` 項目のときの時刻表。全体は `duration` (ms)。
 */
export function originSchedule(
  itemCount: number,
  duration: number
): OriginStep[] {
  const steps: OriginStep[] = [];

  for (const [corner, start] of Object.entries(CROSS_START) as Array<
    [Corner, number]
  >) {
    steps.push({
      part: { kind: "cross", corner },
      delay: start,
      duration: DUR_CROSS,
      easing: EASE_OUT,
    });
  }

  for (const { side, span, reverse } of LINES) {
    steps.push({
      part: { kind: "line", side },
      delay: span.start,
      duration: span.end - span.start,
      easing: EASE_OUT,
      reverse,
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

  const rate = duration / appearDuration(steps);
  return steps.map((step) => ({
    ...step,
    delay: step.delay * rate,
    duration: step.duration * rate,
  }));
}
