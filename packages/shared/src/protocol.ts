/**
 * 本体 (host) と実行環境 (runner) の間で交わすメッセージ。
 *
 * ここがクロスオリジンの信頼境界そのもの (ADR 0007)。受信側は
 * `event.origin` / `event.source` を検証したうえで、さらに中身をこのパーサに通す。
 * 送信側は `targetOrigin` を必ず明示する (`"*"` は使わない)。
 */

import {
  isValidFileName,
  MAX_FILE_COUNT,
  parseSketchFiles,
  type SketchFiles,
} from "./files";
import {
  MAX_THUMBNAIL_BYTES,
  readThumbnailLayout,
  THUMBNAIL_MIME,
  type ThumbnailLayout,
} from "./thumbnails";
import { baseMime, isMotionMime, MAX_MOTION_BYTES } from "./motion";
import { LUMA_CELLS } from "./luma";
import { clampTransitionMs, isTransitionId } from "./transitions";
import { GATED_FEATURES, type GatedFeature } from "./embedding";

/**
 * プロトコルのバージョン。
 * ランナーは `ready` に載せて返し、本体は自分が動かせる版かを確かめる。
 * 本体とランナーは別々にデプロイされるため、片方だけ古い状態が起こりうる。
 *
 * 2: 実行の指示にアセットの URL 表を載せた (ADR 0014)。
 * 3: サムネイルの取得を足した (`capture` / `thumbnail` — ADR 0019)。
 * 4: エディタ上のマウスの位置をスケッチへ渡す経路を足した (`pointer` — ADR 0028)。
 * 5: 操作モードを足した (`focus` / `shortcut` — ADR 0031)。
 * 6: ショートカットに分割表示の切り替えを足した (`shortcut` の `toggle-split` — ADR 0032)。
 * 7: サムネイルの答えに、撮ったときの見え方を足した (`thumbnail` の `layout` — ADR 0040)。
 * 8: 動くサムネイルの撮影を足した (`record` / `motion` — ADR 0042)。
 * 9: 作品の上で見る人が手を動かしたことの知らせを足した (`activity` — #505 / ADR 0079)。
 * 10: 委譲されていない機能を作品が使おうとしたことの知らせを足した (`permission-blocked` — #627)。
 * 11: ランナーが応えるかの問い合わせを足した (`ping` / `pong` — #586)。
 * 12: 撮影の答えに、表示中の作品がカメラ・マイクを使ったかを足した (`thumbnail` の `media` —
 *     #447 の段 2 / #1042)。
 * 13: 録画の答えにも、同じく使った入力を足した (`motion` の `media` — #1047)。
 * 14: ショートカットに保存を足した (`shortcut` の `save` と、実行の指示の `relaySave` — #1296)。
 * 15: 上演として動かす指示 (`run` の `projected`) と、そのために効かなくなった作品の指定の
 *     知らせ (`canvas-fixed`) を足した (#1334)。
 * 16: cast の画面が受けたキーを作品へ渡す経路を足した (`key` — #873)。
 * 17: エラーの短い文と起きた場所を足した (`console` の `error` — #1294)。
 * 18: 作品の明るさの問い合わせを足した (`luma` — #1276)。
 * 19: 上演の作品が、通信が切れると続けられないかもしれないことの知らせを足した
 *     (`external-host` / `assets-missing` — #835)。
 */
export const PROTOCOL_VERSION = 19;

/**
 * 本体が動かせるランナーの最低版。
 *
 * **版は「増える」方向にしか動かさない**。新しいメッセージ型を足しても、
 * 知らない型は両側のパーサが null で捨てるので (`parseHostMessage` /
 * `parseRunnerMessage`)、古い側は「その機能だけ効かない」で済む。壊れるのは
 * **既存のメッセージの意味を変えたとき**だけで、そのときにこの値を上げる。
 *
 * 厳密一致で見ないのは、**デプロイの順序が必ずどちらかを先にする**ため。
 * CI はランナー (preview) を先に出す — 本体を先に出すと iframe の参照先が
 * 欠けるからで、この順は変えられない。一致を求めると、ランナーの版を上げた
 * 瞬間から本体が追いつくまでの数分、**全スケッチが動かない窓**ができる
 * (作品ページの HTML は `s-maxage=60` なので、その分さらに延びる)。
 * 「新しいランナーは受ける」にしておけば、その窓は構造的に生まれない。
 */
export const MIN_RUNNER_PROTOCOL_VERSION = 2;

/**
 * そのランナーを本体が動かせるか。
 *
 * 断るのは**古すぎるランナー**だけ。新しい版は、本体が知っている範囲のやり取りが
 * そのまま通るので受ける。
 */
export function isSupportedRunnerVersion(version: number): boolean {
  return Number.isInteger(version) && version >= MIN_RUNNER_PROTOCOL_VERSION;
}

/** `luma` に答えるようになったランナーの版 (#1276)。 */
const LUMA_PROTOCOL_VERSION = 19;

/** そのランナーが `luma` に答えるか。 */
export function answersLuma(version: number): boolean {
  return Number.isInteger(version) && version >= LUMA_PROTOCOL_VERSION;
}

/** `ping` に答えるようになったランナーの版 (#586)。 */
const PING_PROTOCOL_VERSION = 11;

/**
 * そのランナーが `ping` に答えるか。
 *
 * 知らないメッセージは黙って捨てられるので、古いランナーの無応答は「作品が止まらなく
 * なった」のと区別が付かない。名乗った版で先に分け、答えない版には尋ねない。
 */
export function answersPing(version: number): boolean {
  return Number.isInteger(version) && version >= PING_PROTOCOL_VERSION;
}

/**
 * 通信を識別するマーカー。
 * postMessage は誰でも送れる共有チャネルなので (Vite の HMR なども流れる)、
 * 自分宛てでないメッセージを確実に無視できるようにする。
 */
export const CHANNEL = "p5stage";

/** コンソール出力の種別。 */
export type ConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

const CONSOLE_LEVELS: readonly string[] = [
  "log",
  "info",
  "warn",
  "error",
  "debug",
];

/**
 * 実行の切り替え演出。ダブルバッファを持つランナー側で適用する (ADR 0007)。
 * どの演出にするかは本体の設定なので、実行の指示に乗せて毎回渡す。
 */
export interface TransitionRequest {
  /** 既知の演出 id (transitions.ts のレジストリにあるもの)。 */
  readonly id: string;
  readonly durationMs: number;
}

/**
 * アセットの実行時 URL (ファイル名 → 絶対 URL)。
 *
 * マニフェスト (assets.json) を読んで URL に変えるのは**本体の役目**で、ランナーは
 * この表を引くだけ (ADR 0014)。実行環境に配信オリジンの設定を持たせないため。
 */
export type AssetUrls = Readonly<Record<string, string>>;

/**
 * 撮った画像に写りうる、作品が使った入力 (#447 の段 2 / ADR 0156 決定 6)。
 *
 * カメラの映像は画面にそのまま描かれうる。マイクは画像に写らないが、音に反応する作品は
 * 部屋の様子を描きうるので、決定どおりカメラと同じに扱う。MIDI は含めない。
 */
export const CAPTURE_MEDIA = ["camera", "microphone"] as const;

export type CaptureMedia = (typeof CAPTURE_MEDIA)[number];

/**
 * 上演 (`run` の `projected`) で実行環境が固定する、canvas の指定 (ADR 0081 決定 7)。
 *
 * - `pixelDensity` 1 に固定する。操作する画面の画素密度で、会場の映像の画素が変わらないように
 * - `preserveDrawingBuffer` `true` に固定する。`false` の WebGL の canvas は、出力窓から黒く読める
 */
export const FIXED_CANVAS_SETTINGS = [
  "pixelDensity",
  "preserveDrawingBuffer",
] as const;

export type FixedCanvasSetting = (typeof FIXED_CANVAS_SETTINGS)[number];

/** 作品へ渡すキー。`KeyboardEvent` の同じ名前の値。 */
export interface SketchKey {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
}

/** 本体 → ランナー。 */
export type HostMessage =
  | {
      readonly type: "run";
      readonly gen: number;
      readonly files: SketchFiles;
      /** アセットの実行時 URL。使っていなければ空。 */
      readonly assets: AssetUrls;
      /** null なら即時切替。 */
      readonly transition: TransitionRequest | null;
      /** cast の上演として動かす。{@link FIXED_CANVAS_SETTINGS} を固定する。 */
      readonly projected?: true;
      /**
       * 作品にフォーカスがある間の ⌘/Ctrl + S を、保存として中継してくれ (#1296)。
       * 付けるのはエディタだけ。無ければ、キーは作品とブラウザにそのまま届く。
       */
      readonly relaySave?: true;
    }
  | { readonly type: "stop"; readonly gen: number }
  /**
   * 今表示している実行の静止画をくれ (ADR 0019)。
   * 画素に触れるのは実行環境だけなので、本体は「撮ってくれ」としか言えない。
   */
  | { readonly type: "capture"; readonly gen: number }
  /**
   * 今表示している実行を数秒撮ってくれ (動くサムネイル — ADR 0042)。
   *
   * `capture` と同じく、画素に触れるのは実行環境だけ。撮る長さと大きさは
   * 共通の定数 (`motion.ts`) で決まっているので、本体からは渡さない。
   */
  | { readonly type: "record"; readonly gen: number }
  /**
   * エディタ上でマウスが動いた (ADR 0028)。座標は**ランナー文書の左上を原点**とする
   * CSS ピクセル。
   *
   * 透過エディタが実行面を覆っているため、そのままではスケッチにマウスが届かない。
   * 本体が渡すのは位置だけで、イベントへ組み立ててスケッチへ届けるのはランナー。
   * 実行の世代を持たないのは、届いた時点で表示しているスケッチへ渡せばよいため
   * (古い実行に宛てた位置というものが無い)。
   */
  | { readonly type: "pointer"; readonly x: number; readonly y: number }
  /**
   * 表示中のスケッチへフォーカスを渡してくれ (操作モード — ADR 0031)。
   *
   * 本体が触れるのは自分の iframe 要素までで、その中の (さらに内側の) スケッチの
   * 文書へは届かない。キーで操作するスケッチが、キャンバスをクリックしなくても
   * 入力を受けられるようにするため。世代は持たない (`pointer` と同じ理由)。
   */
  | { readonly type: "focus" }
  /**
   * cast の画面でキーが押された・離された (#873)。上演では作品にフォーカスを渡さないので、
   * cast が使わないキーだけを渡す。世代は持たない (`pointer` と同じ理由)。
   */
  | {
      readonly type: "key";
      readonly phase: "down" | "up";
      readonly key: SketchKey;
    }
  /**
   * 今見えている作品の明るさをくれ (#1276)。文字の色を決めるのに使う。届いた時点の表示に
   * ついて答えればよいので、世代は持たない。
   */
  | { readonly type: "luma" }
  /**
   * 応えられるか (#586)。ランナーは作品と同じイベントループで動くので、作品が無限ループに
   * 入ると `pong` が返らなくなる。尋ねているのは実行ではなくイベントループなので、世代は
   * 持たない。
   */
  | { readonly type: "ping" };

/**
 * ランナーが本体へ中継するキーボードショートカット (ADR 0031)。
 *
 * - `exit-interact`: ⌘/Ctrl + `\` — 操作モードから編集へ戻る
 * - `toggle-split`: ⌘/Ctrl + Shift + `\` — 分割表示の切り替え (ADR 0032)
 * - `run`: ⌘/Ctrl + Enter — 実行
 * - `save`: ⌘/Ctrl + S — 保存。`relaySave` の付いた実行の間だけ (#1296)
 *
 * 操作モードの間 (と、分割表示でスケッチをクリックした後) はフォーカスがスケッチに
 * あり、本体には keydown が届かない。
 */
export type RunnerShortcut = "exit-interact" | "toggle-split" | "run" | "save";

const RUNNER_SHORTCUTS: readonly string[] = [
  "exit-interact",
  "toggle-split",
  "run",
  "save",
];

/**
 * ランナーが `activity` を送る最短の間隔 (ミリ秒)。
 *
 * 作品の上の動きは本体の文書に届かないので (別オリジン — 要件 5.1)、ランナーが代わりに
 * 「手が動いた」とだけ知らせる (#505)。動きのたびには送らず、この間隔に 1 回まで絞る。
 * 本体は札を出したあと、これより十分長い間 (`sketch-cards.ts`) 何も来なければ札を消すので、
 * 動かし続けている間に札が消えることは無い。
 */
export const ACTIVITY_INTERVAL_MS = 500;

/** 作者のファイルの中の場所。行と列は 1 から数える (列が分からなければ 0)。 */
export interface ConsoleErrorLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/**
 * 捕まえたエラーの要点 (#1294)。全文は `console` の `message` にある。
 *
 * 作品の側から来る値なので、本体は場所をそのまま信じず、いまあるファイルと行に合うかを確かめる。
 */
export interface ConsoleErrorInfo {
  /** 原因の 1 文。 */
  readonly summary: string;
  /** 作者のファイルの中で起きた場所。分からなければ null。 */
  readonly location: ConsoleErrorLocation | null;
}

/** ランナー → 本体。 */
export type RunnerMessage =
  | { readonly type: "ready"; readonly protocolVersion: number }
  | { readonly type: "rendered"; readonly gen: number }
  | {
      readonly type: "console";
      readonly level: ConsoleLevel;
      readonly message: string;
      readonly timestamp: number;
      /** 作品のエラーを捕まえたときだけ付く。 */
      readonly error?: ConsoleErrorInfo;
    }
  /** `luma` の答え (`luma.ts` の並び)。読めなければ null。 */
  | { readonly type: "luma"; readonly luma: Uint8Array | null }
  /**
   * `capture` の答え。撮れなければ `image` は null で、`reason` に理由が入る。
   *
   * **撮れなかったことも必ず答える**。黙って返事をしないと、本体からは
   * 「サムネイルを知らない古いランナー」と区別が付かなくなる。
   */
  | {
      readonly type: "thumbnail";
      readonly gen: number;
      readonly image: Blob | null;
      readonly reason: string | null;
      /**
       * 撮ったときの見え方 (ADR 0040)。測れなかった・古いランナーなら null。
       *
       * 画像だけで受け取りは成り立つ (見え方は一覧のホバー再生が使う飾り) ので、
       * 読めない値は画像ごと捨てずに null に倒す。
       */
      readonly layout: ThumbnailLayout | null;
      /**
       * 撮った文書が読み込まれてから使った入力 (#1042)。空の並びは「使っていない」。
       *
       * **null は「分からない」**で、画像が無いとき・版 11 までのランナー (この値を送らない)・
       * 読めない値のとき。カメラの映像が写っているかもしれない画像として扱う (タイムラプスに
       * 残さない — ADR 0156 決定 6)。
       */
      readonly media: readonly CaptureMedia[] | null;
    }
  /**
   * `record` の答え。撮れなければ `video` は null で、`reason` に理由が入る。
   *
   * `thumbnail` と同じく**撮れなかったことも必ず答える**。撮影の途中で再実行された
   * (作者が書き換えた) ときも、打ち切って null で答える。
   */
  | {
      readonly type: "motion";
      readonly gen: number;
      readonly video: Blob | null;
      readonly reason: string | null;
      /**
       * 録画が終わるまでに、撮った文書が使った入力 (#1047)。読み方は `thumbnail` の `media` と
       * 同じで、null は「分からない」(動画が無い・版 12 までのランナー・読めない値)。
       */
      readonly media: readonly CaptureMedia[] | null;
    }
  /** スケッチの中でショートカットが押された (ADR 0031)。 */
  | { readonly type: "shortcut"; readonly action: RunnerShortcut }
  /**
   * 作品の上で見る人がポインタを動かした・押した (#505)。作品ページが版と反応の札を
   * 出すのに使う。中身は持たない (どこを・何でを本体へ渡す理由が無い)。
   *
   * 送り主の文書では他者のコードが動いているので、作品が自分で送ることもできる。
   * できるのは「札を出したままにする」(#505 の前の既定) だけで、ランナーが
   * `ACTIVITY_INTERVAL_MS` に 1 回まで絞るので本体を溢れさせることもない。
   */
  | { readonly type: "activity" }
  /**
   * `ping` の答え (#586)。
   *
   * 作品が自分で送ることもできるが、無限ループに入った作品は送れない。できるのは、エディタに
   * 「止まらなくなった」と知らせるのを遅らせることだけ。
   */
  | { readonly type: "pong" }
  /**
   * 作品がカメラ・マイク・MIDI を使おうとして断られた (#627)。閲覧の場面では最初は
   * 委譲しないので、本体はこれを受けて「この作品に使わせる」の操作を出す。
   *
   * 送り主の文書では他者のコードが動いているので、作品が自分で送ることもできる。
   * できるのは「許すかを閲覧者に尋ねる操作を出す」だけで、許すのは閲覧者の手。
   * 本体は既に委譲している間に来たものを無視する。
   */
  | {
      readonly type: "permission-blocked";
      readonly features: readonly GatedFeature[];
    }
  /**
   * 上演の固定 (`run` の `projected`) と違う値を作品が指定した (#1334)。指定は効いていない。
   * 作品が自分で送ることもできるが、できるのは操作する人への知らせを出すことだけ。
   */
  | {
      readonly type: "canvas-fixed";
      readonly setting: FixedCanvasSetting;
    }
  /**
   * 上演の作品が、外部のサーバと通信した (#835)。ホストごとに 1 回。`canvas-fixed` と同じく、
   * 作品が自分で送ってもできるのは操作する人への知らせを出すことだけ。
   */
  | { readonly type: "external-host"; readonly host: string }
  /** 上演の前に手元へ揃えられなかった素材の数 (#835)。その素材は、使うときに配信元から読む。 */
  | { readonly type: "assets-missing"; readonly count: number };

/** postMessage に載せる封筒。中身だけでは自分宛てか判別できない。 */
export interface Envelope<T> {
  readonly channel: typeof CHANNEL;
  readonly message: T;
}

/** メッセージを封筒に入れる。 */
export function envelope<T>(message: T): Envelope<T> {
  return { channel: CHANNEL, message };
}

/** 封筒を開ける。自分宛てでなければ null。 */
export function unwrap(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as { channel?: unknown; message?: unknown };
  if (candidate.channel !== CHANNEL) return null;
  if (typeof candidate.message !== "object" || candidate.message === null) {
    return null;
  }
  return candidate.message;
}

/** 世代番号・時刻・バージョンはいずれも非負整数。数値らしさをここで一括して確かめる。 */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * 演出の指定を読み取る。指定が無い・未知の id・壊れた値はすべて「演出なし」に倒す。
 *
 * ここで実行そのものを弾かないのは、演出は見た目の飾りであって、スケッチが動かない
 * 理由にはならないため。長さは範囲外でも丸めて受ける (極端な値でフレームの入れ替えが
 * 止まったままにならないよう、上限は必ず効かせる)。
 */
function parseTransition(value: unknown): TransitionRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, durationMs } = value as { id?: unknown; durationMs?: unknown };
  if (!isTransitionId(id)) return null;
  return {
    id,
    durationMs: clampTransitionMs(
      typeof durationMs === "number" ? durationMs : Number.NaN
    ),
  };
}

/**
 * アセットの URL 表を読み取る。表として読めなければ null。
 *
 * 送り主は本体 (origin と source を確かめた相手) だが、**この値はそのまま
 * `img.src` や `fetch` の宛先になる**ので、信頼境界の作法どおり中身を確かめる。
 * `javascript:` や `data:` を通すと、スケッチの中で任意のコードを走らせる入口になる。
 */
function parseAssetUrls(value: unknown): AssetUrls | null {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_FILE_COUNT) return null;

  const urls: Record<string, string> = {};
  for (const [name, url] of entries) {
    if (!isValidFileName(name)) return null;
    if (typeof url !== "string") return null;

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    urls[name] = parsed.href;
  }
  return urls;
}

/**
 * マウスの座標として受けられる上限 (CSS ピクセル、絶対値)。
 *
 * 画面の外へ出た位置も負の値として正当に来るので、符号では弾かない。弾くのは
 * 有限でない値と、どの画面でもあり得ない桁だけ (そのままイベントの `clientX` に
 * なるので、`Infinity` や巨大値をスケッチの計算へ流さない)。
 */
export const MAX_POINTER_COORDINATE = 100_000;

function isPointerCoordinate(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Math.abs(value) <= MAX_POINTER_COORDINATE
  );
}

function parseSketchKey(value: unknown): SketchKey | null {
  if (typeof value !== "object" || value === null) return null;
  const { key, code, keyCode, shiftKey, repeat } = value as Partial<
    Record<keyof SketchKey, unknown>
  >;
  return typeof key === "string" &&
    key !== "" &&
    typeof code === "string" &&
    isNonNegativeInteger(keyCode) &&
    typeof shiftKey === "boolean" &&
    typeof repeat === "boolean"
    ? { key, code, keyCode, shiftKey, repeat }
    : null;
}

/** 受信データを本体 → ランナーのメッセージとして読み取る。妥当でなければ null。 */
export function parseHostMessage(value: unknown): HostMessage | null {
  const message = unwrap(value);
  if (message === null) return null;

  const { type, gen } = message as { type?: unknown; gen?: unknown };

  // 世代を持たない指示。下の世代の検証より先に読む。
  if (type === "focus") return { type: "focus" };
  if (type === "ping") return { type: "ping" };
  if (type === "luma") return { type: "luma" };
  if (type === "pointer") {
    const { x, y } = message as { x?: unknown; y?: unknown };
    if (!isPointerCoordinate(x) || !isPointerCoordinate(y)) return null;
    return { type: "pointer", x, y };
  }
  if (type === "key") {
    const { phase, key } = message as { phase?: unknown; key?: unknown };
    const input = parseSketchKey(key);
    return input === null || (phase !== "down" && phase !== "up")
      ? null
      : { type: "key", phase, key: input };
  }

  if (!isNonNegativeInteger(gen)) return null;

  switch (type) {
    case "run": {
      const files = parseSketchFiles((message as { files?: unknown }).files);
      if (files === null) return null;
      const assets = parseAssetUrls((message as { assets?: unknown }).assets);
      if (assets === null) return null;
      const transition = parseTransition(
        (message as { transition?: unknown }).transition
      );
      const projected = (message as { projected?: unknown }).projected === true;
      const relaySave = (message as { relaySave?: unknown }).relaySave === true;
      return {
        type: "run",
        gen,
        files,
        assets,
        transition,
        ...(projected && { projected }),
        ...(relaySave ? { relaySave } : {}),
      };
    }
    case "stop":
      return { type: "stop", gen };
    case "capture":
      return { type: "capture", gen };
    case "record":
      return { type: "record", gen };
    default:
      return null;
  }
}

/**
 * 受け取った画像を確かめる。形式・大きさが約束と違えば null。
 *
 * 送り主は実行環境 (origin と source を確かめた相手) だが、**そこで動いているのは
 * 他者のコードが触れる文書**なので、信頼境界の作法どおり中身を確かめる。ここを
 * 通った Blob だけが本体から保存のエンドポイントへ送られる。
 */
function parseThumbnailImage(value: unknown): Blob | null {
  if (!(value instanceof Blob)) return null;
  if (value.type !== THUMBNAIL_MIME) return null;
  if (value.size === 0 || value.size > MAX_THUMBNAIL_BYTES) return null;
  return value;
}

/**
 * 受け取った動画を確かめる。形式・大きさが約束と違えば null (ADR 0042)。
 *
 * 形式はパラメータ (`;codecs=...`) を落としたものだけを受ける — 撮る側が落としてから
 * 送る約束で、本体はこの Blob の `type` をそのまま `Content-Type` にして送る。
 */
function parseMotionVideo(value: unknown): Blob | null {
  if (!(value instanceof Blob)) return null;
  if (!isMotionMime(value.type) || baseMime(value.type) !== value.type) {
    return null;
  }
  if (value.size === 0 || value.size > MAX_MOTION_BYTES) return null;
  return value;
}

/**
 * 断られた機能の並びを読む (#627)。知っている機能だけを、重なりを除いて
 * {@link GATED_FEATURES} の順に並べ直す。1 つも残らなければ null。
 */
export function parseGatedFeatures(
  value: unknown
): readonly GatedFeature[] | null {
  if (!Array.isArray(value)) return null;
  const features = GATED_FEATURES.filter((feature) => value.includes(feature));
  return features.length === 0 ? null : features;
}

/**
 * 撮影の答えの、使った入力の並びを読む (#1042)。知っている入力だけを、重なりを除いて
 * {@link CAPTURE_MEDIA} の順に並べ直す。並びでなければ null (分からない)。
 *
 * 知らない名前だけの並びは空 (使っていない) になる。新しいランナーが入力を足すときは、
 * 先に本体の {@link CAPTURE_MEDIA} に足してから送る。
 */
export function parseCaptureMedia(
  value: unknown
): readonly CaptureMedia[] | null {
  if (!Array.isArray(value)) return null;
  return CAPTURE_MEDIA.filter((media) => value.includes(media));
}

/** 外部のホスト (ポート付きも可) を読む (#835)。操作画面に出すので、ホストの形だけを通す。 */
export function parseHostName(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9.:[\]_-]{1,253}$/i.test(value)
    ? value
    : null;
}

/** 固定した指定の名前を読む (#1334)。知らない名前は null。 */
export function parseFixedCanvasSetting(
  value: unknown
): FixedCanvasSetting | null {
  return FIXED_CANVAS_SETTINGS.find((setting) => setting === value) ?? null;
}

/** エラーの要点を読む。場所だけが読めなければ、場所の無いものとして通す。 */
function parseConsoleError(value: unknown): ConsoleErrorInfo | null {
  if (typeof value !== "object" || value === null) return null;
  const { summary, location } = value as Record<string, unknown>;
  if (typeof summary !== "string" || summary === "") return null;
  if (typeof location !== "object" || location === null)
    return { summary, location: null };
  const { file, line, column } = location as Record<string, unknown>;
  if (
    typeof file !== "string" ||
    !isValidFileName(file) ||
    !isNonNegativeInteger(line) ||
    line === 0 ||
    !isNonNegativeInteger(column)
  )
    return { summary, location: null };
  return { summary, location: { file, line, column } };
}

/** 受信データをランナー → 本体のメッセージとして読み取る。妥当でなければ null。 */
export function parseRunnerMessage(value: unknown): RunnerMessage | null {
  const message = unwrap(value);
  if (message === null) return null;

  const record = message as Record<string, unknown>;
  switch (record.type) {
    case "ready":
      return isNonNegativeInteger(record.protocolVersion)
        ? { type: "ready", protocolVersion: record.protocolVersion }
        : null;
    case "rendered":
      return isNonNegativeInteger(record.gen)
        ? { type: "rendered", gen: record.gen }
        : null;
    case "thumbnail": {
      if (!isNonNegativeInteger(record.gen)) return null;
      const image = parseThumbnailImage(record.image);
      // 中身が読めなかったときも「撮れなかった」として通す。捨ててしまうと
      // 本体は返事を待ち続け、タイムアウトまで次の保存を待たせることになる。
      const reason = typeof record.reason === "string" ? record.reason : null;
      return {
        type: "thumbnail",
        gen: record.gen,
        image,
        reason:
          // eslint-disable-next-line p5stage/both-languages -- 画面には出さない (撮れなかった印)
          image === null ? (reason ?? "画像を受け取れませんでした") : null,
        // 画像が無ければ見え方も使った入力も意味を持たない。
        layout: image === null ? null : readThumbnailLayout(record.layout),
        media: image === null ? null : parseCaptureMedia(record.media),
      };
    }
    case "motion": {
      if (!isNonNegativeInteger(record.gen)) return null;
      const video = parseMotionVideo(record.video);
      // `thumbnail` と同じく、読めなかったときも「撮れなかった」として通す。
      const reason = typeof record.reason === "string" ? record.reason : null;
      return {
        type: "motion",
        gen: record.gen,
        video,
        reason:
          // eslint-disable-next-line p5stage/both-languages -- 画面には出さない (撮れなかった印)
          video === null ? (reason ?? "動画を受け取れませんでした") : null,
        media: video === null ? null : parseCaptureMedia(record.media),
      };
    }
    case "activity":
      return { type: "activity" };
    case "pong":
      return { type: "pong" };
    case "luma":
      return {
        type: "luma",
        luma:
          record.luma instanceof Uint8Array && record.luma.length === LUMA_CELLS
            ? record.luma
            : null,
      };
    case "permission-blocked": {
      const features = parseGatedFeatures(record.features);
      return features === null
        ? null
        : { type: "permission-blocked", features };
    }
    case "canvas-fixed": {
      const setting = parseFixedCanvasSetting(record.setting);
      return setting === null ? null : { type: "canvas-fixed", setting };
    }
    case "external-host": {
      const host = parseHostName(record.host);
      return host === null ? null : { type: "external-host", host };
    }
    case "assets-missing":
      return isNonNegativeInteger(record.count) && record.count > 0
        ? { type: "assets-missing", count: record.count }
        : null;
    case "shortcut":
      return typeof record.action === "string" &&
        RUNNER_SHORTCUTS.includes(record.action)
        ? { type: "shortcut", action: record.action as RunnerShortcut }
        : null;
    case "console": {
      const { level, message: text, timestamp } = record;
      if (typeof level !== "string" || !CONSOLE_LEVELS.includes(level)) {
        return null;
      }
      if (typeof text !== "string" || !isNonNegativeInteger(timestamp))
        return null;
      const error = parseConsoleError(record.error);
      return {
        type: "console",
        level: level as ConsoleLevel,
        message: text,
        timestamp,
        ...(error === null ? {} : { error }),
      };
    }
    default:
      return null;
  }
}
