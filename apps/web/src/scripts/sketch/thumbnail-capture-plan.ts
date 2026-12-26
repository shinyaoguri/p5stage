/**
 * 撮影モード (#891 / ADR 0134・0135) の判断のうち、DOM に触れないもの。
 *
 * 入れるかどうかの判断と表示の計算をここに出して単体テストで固定する。画面の部品は
 * `thumbnail-capture.ts`、入口は作品情報のパネルの「サムネイル」の行 (`sketch-info-panel.ts`)。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";

const t = savingMessages(pageLocale());

/**
 * 長押しと見なす長さ (ミリ秒)。これより長く押していると、決まった瞬間から動き
 * (`MOTION_DURATION_MS`) を撮る。短く離せばそのコマ。
 *
 * 押した指を離すまでの時間は、ふつうのタップで 100〜200ms ほど。押し続ける意思が
 * はっきりする長さとして、OS の長押しの既定 (400〜500ms) の短い方に合わせる。
 */
export const LONG_PRESS_MS = 400;

/** 撮ったことを知らせる確認を出しておく長さ (ミリ秒)。 */
export const CONFIRM_MS = 4000;

/** 撮影モードに入れるかを決める材料。 */
export interface CaptureReadiness {
  /** 保存した作品か (器があり、版がある)。 */
  readonly saved: boolean;
  /** 凍結した作品か (ADR 0026)。 */
  readonly frozen: boolean;
  /** 保存していない変更があるか (保存の途中を含む)。 */
  readonly unsaved: boolean;
  /** 最後に頼んだ実行の中身が、保存した版の中身と同じか (#334)。 */
  readonly showingSaved: boolean;
  /** 今の実行は撮れなかった (canvas が無い・汚れている)。次に実行するまで続く。 */
  readonly uncapturable: boolean;
}

/** 入れない理由 (利用者に見せる)。入れるなら null。 */
export function captureBlockedReason(state: CaptureReadiness): string | null {
  if (!state.saved) return t.captureUnsaved;
  if (state.frozen) {
    return t.captureFrozen;
  }
  // サムネイルは保存した版に付く。保存していない変更が画面にあると、撮った画像と版がずれる。
  if (state.unsaved) {
    return t.captureDirty;
  }
  if (!state.showingSaved) {
    return t.captureNotShown;
  }
  if (state.uncapturable) {
    return t.captureImpossible;
  }
  return null;
}

/** 録画の経過の表示 (`1.2 / 2 秒`)。経過は 0〜長さに収める。 */
export function recordingProgress(
  elapsedMs: number,
  durationMs: number
): { readonly ratio: number; readonly label: string } {
  const clamped = Math.min(Math.max(elapsedMs, 0), durationMs);
  const seconds = (value: number) => (value / 1000).toFixed(1);
  return {
    ratio: durationMs <= 0 ? 1 : clamped / durationMs,
    label: t.recordingTime(seconds(clamped), seconds(durationMs)),
  };
}

/**
 * パネルが撮影の面 (実行プレビュー) に重なるか。重なるなら、パネルを閉じてから入る
 * (狭い幅・重ねの並べ方では、パネルが作品を隠すため)。
 */
export function overlaps(
  a: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
  b: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  }
): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}
