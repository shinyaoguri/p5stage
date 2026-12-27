/**
 * 上演の環境チェック (#1334 / ADR 0081 決定 6・7)。測った値から、操作画面に出す行を作る。
 *
 * どれも知らせるだけで、上演は止めない。会場に映る出力窓には出さない。
 */

import type {
  CastFitMode,
  FixedCanvasSetting,
  ReceiverMetrics,
  Size,
} from "@p5stage/shared";

import type { castMessages } from "../../lib/i18n/cast";

/** 出力窓の今の見え方。 */
export interface OutputView {
  /** 窓の大きさ (画面の画素)。 */
  readonly size: Size;
  /** 画面の拡大率 (`devicePixelRatio`)。 */
  readonly scale: number;
  readonly fullscreen: boolean;
}

export interface Check {
  /** `warn` は直した方がよいこと、`note` は知っておくこと。 */
  readonly level: "ok" | "note" | "warn";
  readonly text: string;
}

type Messages = ReturnType<typeof castMessages>;

/** これより遅いと動きが粗く見える。30 Hz のプロジェクタを警告にしない値。 */
const SLOW_FPS = 25;

const sizeText = ({ width, height }: Size): string => `${width}×${height}`;
const sameSize = (a: Size, b: Size): boolean =>
  a.width === b.width && a.height === b.height;

/**
 * Chrome 系か。上演はここだけを前提にする (決定 6)。iOS の Chrome (`CriOS`) は中身が WebKit なので
 * 含めない。
 */
export function isChromium(userAgent: string): boolean {
  return /Chrom(e|ium)\/\d/.test(userAgent);
}

/** 出力 1 つの行。`output` はプロジェクタの解像度。 */
export function outputChecks(
  output: Size,
  view: OutputView | null,
  metrics: ReceiverMetrics | null,
  t: Messages
): Check[] {
  if (view === null) return [];
  const checks: Check[] = [
    sameSize(view.size, output)
      ? { level: "ok", text: t.windowSize(sizeText(view.size)) }
      : {
          level: "warn",
          text: view.fullscreen
            ? t.screenMismatch(sizeText(view.size), sizeText(output))
            : t.notFullscreen(sizeText(view.size)),
        },
  ];
  if (view.scale !== 1) {
    checks.push({
      level: "note",
      text: t.displayScale(Math.round(view.scale * 100)),
    });
  }
  if (metrics !== null) {
    const { fps } = metrics;
    checks.push(
      fps === 0
        ? { level: "warn", text: t.notDrawing }
        : fps < SLOW_FPS
          ? { level: "warn", text: t.slow(fps) }
          : { level: "ok", text: `${fps} fps` }
    );
  }
  return checks;
}

export interface PerformanceFacts {
  readonly userAgent: string;
  /** 作品の canvas の画素。まだ分からなければ null。 */
  readonly content: Size | null;
  readonly canvas: Size;
  readonly fit: CastFitMode;
  readonly fixed: ReadonlySet<FixedCanvasSetting>;
  /** 作品が通信した外部のホスト。 */
  readonly externalHosts: ReadonlySet<string>;
  /** 手元に揃えられなかった素材の数。 */
  readonly missingAssets: number;
}

/** 出力によらない行 (ブラウザと作品)。 */
export function performanceChecks(
  facts: PerformanceFacts,
  t: Messages
): Check[] {
  const { userAgent, content, canvas, fit, fixed } = facts;
  const checks: Check[] = [
    isChromium(userAgent)
      ? { level: "ok", text: t.browserOk }
      : { level: "warn", text: t.browserUntested },
  ];
  if (content !== null && !sameSize(content, canvas)) {
    const say = {
      contain: t.resizedContain,
      cover: t.resizedCover,
      stretch: t.resizedStretch,
    }[fit];
    checks.push({
      level: "note",
      text: say(sizeText(content), sizeText(canvas)),
    });
  }
  if (fixed.has("pixelDensity")) {
    checks.push({ level: "note", text: t.pixelDensityFixed });
  }
  if (fixed.has("preserveDrawingBuffer")) {
    checks.push({ level: "note", text: t.drawingBufferFixed });
  }
  if (facts.missingAssets > 0) {
    checks.push({ level: "warn", text: t.assetsMissing(facts.missingAssets) });
  }
  if (facts.externalHosts.size > 0) {
    checks.push({
      level: "note",
      text: t.externalHosts([...facts.externalHosts].join(", ")),
    });
  }
  return checks;
}
