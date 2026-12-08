/**
 * 実行中のスケッチを数秒撮る (動くサムネイル — #268 / ADR 0042)。
 *
 * 静止画 (`capture.ts`) と同じく、**画素に触れられるのはここだけ**。本体は `record` と
 * 言い、結果の動画だけを受け取る。
 *
 * 作り方: いちばん大きい canvas を、ランナー文書側の小さな canvas へ毎フレーム
 * 描き写し、その canvas を `captureStream` → `MediaRecorder` で録る。エンコードは
 * ブラウザ任せで、エンコーダを抱えない。描き写すのは、撮る大きさを元の canvas と
 * 切り離すため (元のまま録ると 4K の canvas は 4K の動画になる)。
 *
 * 撮れない状況は静止画より多い (録画の形式に対応していない・タブが裏にある・撮影中に
 * 書き換えられた)。どれも実行の失敗ではないので、理由を添えて「撮れなかった」を返す。
 */

import {
  baseMime,
  isMotionMime,
  MAX_MOTION_BYTES,
  MOTION_BITS_PER_SECOND,
  MOTION_DURATION_MS,
  MOTION_FRAME_RATE,
} from "@p5stage/shared";

import { largestCanvas } from "./capture";
import { pickRecorderType, recordingSize } from "./record-plan";

/** 撮影の結果。撮れなければ `video` は null で `reason` が入る。 */
export interface RecordResult {
  readonly video: Blob | null;
  readonly reason: string | null;
}

function failed(reason: string): RecordResult {
  return { video: null, reason };
}

export interface RecordOptions {
  /**
   * 撮っている文書がまだ表示中か。再実行で差し替わったら false を返す。
   *
   * 撮っているのは保存が着地した版の姿なので、途中で書き換えられたフレームを混ぜない。
   */
  isCurrent(): boolean;
  /** 撮る長さ (テスト用に縮められる)。 */
  durationMs?: number;
}

/**
 * 表示中のスケッチ文書を数秒撮る。
 *
 * WebGL の canvas も描き写せる — p5 は `preserveDrawingBuffer: true` でコンテキストを
 * 作るため (ADR 0019 の静止画と同じ前提)。
 */
export async function recordSketch(
  doc: Document | null,
  options: RecordOptions
): Promise<RecordResult> {
  if (doc === null) return failed("実行中のスケッチがありません");
  if (typeof MediaRecorder === "undefined") {
    return failed("このブラウザは録画に対応していません");
  }
  // 裏のタブでは描画が止まり、1 コマだけの動画になる。
  if (document.hidden) return failed("画面に出ていないので撮れません");

  const mimeType = pickRecorderType((type) =>
    MediaRecorder.isTypeSupported(type)
  );
  if (mimeType === null) return failed("録画できる形式がありません");

  const source = largestCanvas(doc);
  if (source === null) return failed("スケッチに canvas がありません");

  const size = recordingSize(source.width, source.height);
  if (size === null) return failed("canvas の大きさを読めません");

  // 描き写し先はランナー文書側に作る (`capture.ts` と同じ理由)。DOM には足さない。
  const target = document.createElement("canvas");
  target.width = size.width;
  target.height = size.height;
  const context = target.getContext("2d");
  if (context === null) return failed("録画の準備ができませんでした");

  try {
    context.drawImage(source, 0, 0, size.width, size.height);
    // 外部の画像を CORS 無しで読み込んだ canvas は汚染されていて、描画先も汚染される。
    // そのまま録ろうとすると `captureStream` が SecurityError になるので、先に確かめる。
    context.getImageData(0, 0, 1, 1);
  } catch {
    return failed(
      "canvas の中身を読み出せません (CORS 無しで読み込んだ画像がある可能性があります)"
    );
  }

  let stream: MediaStream;
  let recorder: MediaRecorder;
  try {
    stream = target.captureStream(MOTION_FRAME_RATE);
    recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: MOTION_BITS_PER_SECOND,
    });
  } catch {
    return failed("録画を始められませんでした");
  }

  const durationMs = options.durationMs ?? MOTION_DURATION_MS;
  const chunks: Blob[] = [];
  let aborted: string | null = null;
  let frame = 0;

  const finished = new Promise<void>((resolve) => {
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener("stop", () => resolve());
    recorder.addEventListener("error", () => {
      aborted ??= "録画に失敗しました";
      resolve();
    });
  });

  const stop = (reason: string | null): void => {
    if (reason !== null) aborted ??= reason;
    cancelAnimationFrame(frame);
    if (recorder.state !== "inactive") recorder.stop();
  };

  const draw = (): void => {
    if (!options.isCurrent()) {
      stop("撮影の途中でスケッチが差し替わりました");
      return;
    }
    try {
      context.drawImage(source, 0, 0, size.width, size.height);
    } catch {
      // 撮影の途中で canvas が汚染された (外部画像を後から読み込んだ)。
      stop("canvas の中身を読み出せません");
      return;
    }
    frame = requestAnimationFrame(draw);
  };

  recorder.start();
  frame = requestAnimationFrame(draw);
  const timer = setTimeout(() => stop(null), durationMs);

  await finished;
  clearTimeout(timer);
  cancelAnimationFrame(frame);
  for (const track of stream.getTracks()) track.stop();

  if (aborted !== null) return failed(aborted);

  // 形式はパラメータを落として名乗る (プロトコルの約束 — `parseRunnerMessage`)。
  const type = baseMime(recorder.mimeType || mimeType);
  if (!isMotionMime(type)) return failed("録画の形式を読めません");
  const video = new Blob(chunks, { type });
  if (video.size === 0) return failed("録画が空でした");
  if (video.size > MAX_MOTION_BYTES) return failed("録画が大きすぎます");
  return { video, reason: null };
}
