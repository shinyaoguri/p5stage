/**
 * 別オリジンのランナーを本体側から操作するクライアント (ADR 0007)。
 *
 * 本体のコードは他者のコードに触れない。ここがやるのは iframe を 1 枚置くことと、
 * postMessage の作法 (origin / source の検証、targetOrigin の明示) を守ることだけ。
 */

import {
  MIN_RUNNER_PROTOCOL_VERSION,
  MOTION_DURATION_MS,
  SKETCH_ALLOW,
  SKETCH_SANDBOX,
  answersLuma,
  answersPing,
  envelope,
  isSupportedRunnerVersion,
  parseRunnerMessage,
  type AssetUrls,
  type CaptureMedia,
  type ConsoleErrorInfo,
  type ConsoleLevel,
  type FixedCanvasSetting,
  type GatedFeature,
  type HostMessage,
  type RunnerShortcut,
  type SketchFiles,
  type SketchKey,
  type ThumbnailLayout,
  type TransitionRequest,
} from "@p5stage/shared";

import { sketchMessages } from "../lib/i18n/sketch";
import { pageLocale } from "./ui/page-locale";
import { sameSketchFiles } from "./sketch/same-files";
import { StallWatch } from "./stall-watch";

/** 撮れた静止画と、撮ったときの見え方 (ADR 0019 / 0040)。 */
export interface CapturedThumbnail {
  readonly image: Blob;
  /** 測れなかった・古いランナーなら null。 */
  readonly layout: ThumbnailLayout | null;
  /**
   * 撮った文書が読み込まれてから使った入力 (カメラ・マイク — #1042)。空の並びは使っていない。
   * 無い・null は分からない (版 11 までのランナー)。最初のサムネイルの自動は、カメラを使って
   * いないと分かっているときだけ登録する (`thumbnail-uploader.ts`)。
   */
  readonly media?: readonly CaptureMedia[] | null;
}

/** 撮れた動きと、録画が終わるまでに使った入力 (ADR 0042 / #1047)。 */
export interface CapturedMotion {
  readonly video: Blob;
  /** 空の並びは使っていない。null は分からない (版 12 までのランナー)。 */
  readonly media: readonly CaptureMedia[] | null;
}

export interface PreviewHostOptions {
  /** 実行環境のオリジン。本体と別であることは resolveOrigins で検証済みのものを渡す。 */
  readonly previewOrigin: string;
  /**
   * iframe の `allow` (Permissions Policy の委譲)。既定は {@link SKETCH_ALLOW}。
   *
   * 一覧のホバー再生 (ADR 0040) は空にする — 音 (`autoplay`) もカメラ・マイクも
   * 委譲しない。マウスを乗せただけで音が鳴ったり、カメラの許可を求められたりしない
   * ようにするため。作品ページとトップは `SKETCH_VIEW_ALLOW` (カメラ・マイク・MIDI は
   * 閲覧者が許すまで委譲しない — #627)。後から広げるときは {@link PreviewHost.reload}。
   */
  readonly allow?: string;
  /** スケッチのコンソール出力。 */
  onConsole?(
    level: ConsoleLevel,
    message: string,
    timestamp: number,
    error?: ConsoleErrorInfo
  ): void;
  /** 実行した世代が画面に出た。 */
  onRendered?(gen: number): void;
  /** ランナーとつながった。 */
  onReady?(): void;
  /** プロトコルの不一致など、本体側で気付いた異常。 */
  onError?(message: string): void;
  /**
   * スケッチの中でショートカットが押された (操作モード — ADR 0031)。
   *
   * 操作モードの間はフォーカスがスケッチにあり、本体には keydown が届かない。
   * ランナーが受け取って中継してくる。
   */
  onShortcut?(action: RunnerShortcut): void;
  /**
   * 作品にフォーカスがある間の ⌘/Ctrl + S も `onShortcut` で受ける (#1296)。渡すのはエディタだけ。
   * ほかのページでは、作品とブラウザのキーのまま残す。
   */
  readonly relaySave?: true;
  /**
   * 見る人が作品の上で手を動かした (#505)。ランナーが `ACTIVITY_INTERVAL_MS` に 1 回まで
   * 絞って知らせる。古いランナー (版 8 まで) からは来ない。
   */
  onActivity?(): void;
  /** `requestLuma` の答え (`packages/shared/src/luma.ts` の並び)。読めなければ null。 */
  onLuma?(luma: Uint8Array | null): void;
  /**
   * 作品が委譲されていない機能を使おうとして断られた (#627)。古いランナー (版 9 まで)
   * からは来ない。送り主の文書では他者のコードが動いているので、受けた側にできるのは
   * 閲覧者に尋ねることまでにする。
   */
  onPermissionBlocked?(features: readonly GatedFeature[]): void;
  /**
   * 作品が止まらなくなった (true)・また応えるようになった (false) (#586)。
   *
   * 渡したときだけランナーに尋ねる。渡すのはエディタだけ — 閲覧者は作品を直せない。
   * `ping` を知らない古いランナー (版 10 まで) には尋ねないので、知らせも来ない。
   */
  onStalled?(stalled: boolean): void;
  /**
   * 止まらなくなった作品を動かし直すオリジンを、呼ぶたびに新しく返す (#681 / ADR 0103 の追記)。
   *
   * 固まったプロセスは同じオリジンの iframe を作り直しても使われ続けるので、別のオリジンへ移る。
   * 渡すと、止まらなくなった後の {@link PreviewHost.run} と {@link PreviewHost.stop} がそこへ移り、
   * ランナーがつながらないこと (前の固まったプロセスに入った) も `onStalled` で知らせる。
   */
  nextOrigin?(): string;
  /**
   * cast の上演として動かす (#1334)。canvas の画素密度と描画バッファを実行環境が固定する。
   * 古いランナー (版 13 まで) では固定されず、そのまま動く。
   */
  readonly projected?: boolean;
  /** 上演の固定と違う値を作品が指定した。指定は効いていない。 */
  onCanvasFixed?(setting: FixedCanvasSetting): void;
  /** 上演の作品が外部のサーバと通信した (#835)。ホストごとに 1 回。 */
  onExternalHost?(host: string): void;
  /** 上演の前に揃えられなかった素材がある (#835)。 */
  onAssetsMissing?(count: number): void;
}

/** ランナーのパス。 */
const RUNNER_PATH = "/runner/";

/** ランナーの URL。作品のコンソールに出す文を、開いている画面の言語にする (#1312)。 */
function runnerUrl(origin: string): string {
  const url = new URL(RUNNER_PATH, origin);
  if (pageLocale() === "en") url.hash = "en";
  return url.href;
}

/**
 * サムネイルの返事を待つ上限 (Phase 4-4)。
 *
 * サムネイルを知らない古いランナーは `capture` を無視するので、**待ち切りは
 * 通常運転の一部**。実行には何の影響も無いので、待ちは短くてよい。
 */
const CAPTURE_TIMEOUT_MS = 3000;

/**
 * 動くサムネイルの返事を待つ上限 (ADR 0042)。撮る長さに、描き写しの準備と
 * エンコードの仕上げの分を足す。`record` を知らない古いランナーはここで待ち切る。
 */
const RECORD_TIMEOUT_MS = MOTION_DURATION_MS + 5000;

/**
 * 撮影の前に、頼む世代が画面に出る (`rendered`) のを待つ上限 (#223)。
 *
 * ランナーは新しい実行を裏のフレームに読み込み、`load` (p5 の CDN やアセットの取得を
 * 含む) と次の描画の後に表へ出す。保存がそれより先に着地することがあるので、撮る前に
 * 出るのを待つ。読み込みが遅いスケッチでも撮れるよう長めに取り、待ち切ったら撮らない
 * (前の実行の画像を新しい版の顔にしない)。
 */
const RENDER_WAIT_MS = 15_000;

export class PreviewHost {
  #frame: HTMLIFrameElement;
  #origin: string;
  readonly #options: PreviewHostOptions;
  readonly #abort = new AbortController();

  /** 作品が止まらなくなったことの見張り。知らせる先が無ければ null (#586)。 */
  readonly #stallWatch: StallWatch | null;
  /** 止まらなくなったと知らせている (#681)。 */
  #stalled = false;

  #ready = false;
  /** つながっているランナーが `ping` に答えるか (#586)。 */
  #answersPing = false;
  /** つながっているランナーが `luma` に答えるか (#1276)。 */
  #answersLuma = false;
  #generation = 0;
  /** 最後に頼んだ実行 (`run`) の世代。止めた後は撮れる描画が出てこない (#223)。 */
  #runGeneration = 0;
  /**
   * 最後に頼んだ実行 (`run`) の中身。止めた後は null (#334)。
   *
   * 撮れるのはこの中身の描画なので、撮影を頼まれたら、付ける先の版の中身と比べる。
   */
  #runFiles: SketchFiles | null = null;
  /** 最後に頼んだ実行のアセットの URL 表。読み込み直したときに流し直す (#627)。 */
  #runAssets: AssetUrls = {};
  /** ランナーが最後に「画面に出した」と答えた実行の世代 (#223)。 */
  #renderedGeneration = 0;
  /** 画面に出るのを待っている撮影の要求。出たか、待つ意味が無くなったら呼ぶ。 */
  readonly #renderWaiters = new Set<() => void>();
  /** ランナーが ready を返す前に来た実行。つながった時点で流す。 */
  #pending: HostMessage | null = null;
  /** 同じ世代の保存とインスペクタが 1 回の撮影を共有する。 */
  readonly #captures = new Map<
    number,
    {
      result: Promise<CapturedThumbnail | null>;
      settle: (captured: CapturedThumbnail | null) => void;
    }
  >();
  /** 答えを待っている動画の要求 (世代 → 結果を受け取る関数)。 */
  readonly #recordings = new Map<
    number,
    (captured: CapturedMotion | null) => void
  >();
  /** 次の描画で送るマウスの位置 (本体の viewport 座標)。送る予約が無ければ null。 */
  #pointer: { readonly clientX: number; readonly clientY: number } | null =
    null;

  constructor(container: HTMLElement, options: PreviewHostOptions) {
    this.#options = options;
    this.#origin = new URL(options.previewOrigin).origin;
    this.#stallWatch =
      options.onStalled === undefined
        ? null
        : new StallWatch({
            ping: () => this.#post({ type: "ping" }),
            onChange: (stalled) => {
              this.#stalled = stalled;
              options.onStalled?.(stalled);
            },
          });

    this.#frame = this.#createFrame(options.allow ?? SKETCH_ALLOW);

    window.addEventListener("message", this.#onMessage, {
      signal: this.#abort.signal,
    });
    container.appendChild(this.#frame);
    this.#watchLoading();
  }

  #createFrame(allow: string): HTMLIFrameElement {
    const frame = document.createElement("iframe");
    frame.className = "preview-frame";
    frame.title = sketchMessages(pageLocale()).output;
    frame.setAttribute("sandbox", SKETCH_SANDBOX);
    frame.setAttribute("allow", allow);
    frame.src = runnerUrl(this.#origin);
    return frame;
  }

  #watchLoading(): void {
    if (this.#options.nextOrigin !== undefined) this.#stallWatch?.loading();
  }

  /** 止まらなくなっていれば、固まった iframe を捨てて新しいオリジンのランナーに替える (#681)。 */
  #leaveStalled(): void {
    const next = this.#stalled ? this.#options.nextOrigin?.() : undefined;
    if (next === undefined) return;
    this.#disconnect();
    this.#origin = new URL(next).origin;
    const stalled = this.#frame;
    this.#frame = this.#createFrame(
      stalled.getAttribute("allow") ?? SKETCH_ALLOW
    );
    stalled.replaceWith(this.#frame);
    this.#watchLoading();
  }

  /** 今のランナーを相手にしない。消えるランナーからは答えが来ないので、待っている要求も閉じる。 */
  #disconnect(): void {
    this.#ready = false;
    this.#pending = null;
    this.#stallWatch?.cancel();
    this.#settleRequests();
  }

  /** 今見えている作品の明るさを尋ねる (#1276)。尋ねられなければ false。 */
  requestLuma(): boolean {
    if (!this.#ready || !this.#answersLuma) return false;
    this.#post({ type: "luma" });
    return true;
  }

  /**
   * スケッチを実行する。ランナーが未接続なら、つながった時点で実行する。
   *
   * 切り替えの演出は本体の設定だが、動かすのはダブルバッファを持つランナーなので
   * (ADR 0007)、実行のたびに指示に乗せて渡す。
   *
   * アセットの URL 表も同じく毎回渡す。マニフェストを読んで URL に変えるのは
   * **本体の役目**で、実行環境は配信オリジンを知らない (ADR 0014)。
   */
  run(
    files: SketchFiles,
    assets: AssetUrls = {},
    transition: TransitionRequest | null = null
  ): void {
    this.#leaveStalled();
    this.#generation += 1;
    this.#runGeneration = this.#generation;
    this.#runFiles = files;
    this.#runAssets = assets;
    // 前の世代を待っている撮影は、追い越されたので待つ意味が無くなった。
    this.#notifyRenderWaiters();
    this.#send({
      type: "run",
      gen: this.#generation,
      files,
      assets,
      transition,
      ...(this.#options.projected === true && { projected: true }),
      ...(this.#options.relaySave === true ? { relaySave: true } : {}),
    });
  }

  /**
   * `allow` を変えてランナーを読み込み直し、最後の実行を流し直す (#627)。
   *
   * 委譲 (Permissions Policy) が効くのは iframe の読み込みの時点なので、属性を書き換える
   * だけでは届かない。読み込み直すとランナーとのハンドシェイクからやり直しになり、
   * 実行は `#pending` に預けてつながった時点で流す。演出は付けない (開いた時点の姿に戻す)。
   * 同じ値なら何もしない。
   */
  reload(allow: string): void {
    if (this.#frame.getAttribute("allow") === allow) return;
    this.#frame.setAttribute("allow", allow);
    this.#disconnect();
    this.#frame.src = runnerUrl(this.#origin);
    this.#watchLoading();
    const files = this.#runFiles;
    if (files !== null) this.run(files, this.#runAssets);
  }

  /** 実行中のスケッチを止める。 */
  stop(): void {
    this.#leaveStalled();
    this.#generation += 1;
    this.#runFiles = null;
    this.#send({ type: "stop", gen: this.#generation });
    // 止めた後に出る描画は無い。前の世代を待っている撮影は待つ意味が無くなった。
    this.#notifyRenderWaiters();
  }

  /**
   * 今出ている描画を PNG で受け取る。撮れなければ null (Phase 4-4 / ADR 0019)。
   * 撮ったときの見え方 (ADR 0040) も一緒に受け取る。
   *
   * 撮るのは実行環境で、本体は画素に触れない。待ち切り・古いランナー・撮影の失敗は
   * すべて null に倒す — **サムネイルは飾りなので、呼び出し側に失敗の分岐を作らせない**。
   *
   * 実行を待たせない (`#pending` に溜めない) のは、つながる前に撮った画像が存在しない
   * ため。溜めても、流れる頃には別の世代になっている。
   *
   * `files` は撮った画像を付ける先の中身 (保存が送った中身)。最後に頼んだ実行の中身と
   * 違えば撮らない — 実行した後に書き換えて実行せずに保存すると、出ているのは保存した
   * 版ではない画像になる (#334)。ここで実行し直して撮ることはしない (手で実行していない
   * のに画面が動くため)。比べるのは世代を決めるのと同じ時点で、後から実行し直されても
   * 下の世代の照合 (#223) が撮らせない。
   */
  capture(
    files: SketchFiles,
    timeoutMs: number = CAPTURE_TIMEOUT_MS
  ): Promise<CapturedThumbnail | null> {
    const target = this.#frame.contentWindow;
    if (!this.#ready || target === null) return Promise.resolve(null);
    if (!this.#isRunning(files)) return Promise.resolve(null);

    const gen = this.#generation;
    return this.#whenRendered(gen).then((rendered) =>
      rendered ? this.#requestCapture(target, gen, timeoutMs) : null
    );
  }

  #requestCapture(
    target: Window,
    gen: number,
    timeoutMs: number
  ): Promise<CapturedThumbnail | null> {
    const pending = this.#captures.get(gen);
    if (pending) return pending.result;
    const { promise, resolve } =
      Promise.withResolvers<CapturedThumbnail | null>();
    const settle = (captured: CapturedThumbnail | null) => {
      clearTimeout(timer);
      this.#captures.delete(gen);
      resolve(captured);
    };
    const timer = setTimeout(() => settle(null), timeoutMs);
    this.#captures.set(gen, { result: promise, settle });
    target.postMessage(
      envelope({ type: "capture", gen } satisfies HostMessage),
      this.#origin
    );
    return promise;
  }

  /**
   * 今出ている実行を数秒撮った動画を受け取る。撮れなければ null (ADR 0042)。
   *
   * 作法は {@link capture} と同じ — 待ち切り・古いランナー・撮影の失敗はすべて null。
   * 最後に頼んだ実行の中身が `files` と違えば撮らない (#334)。
   * 撮影の途中で再実行すると、ランナーが打ち切って null を答える。
   */
  record(
    files: SketchFiles,
    timeoutMs: number = RECORD_TIMEOUT_MS
  ): Promise<CapturedMotion | null> {
    const target = this.#frame.contentWindow;
    if (!this.#ready || target === null) return Promise.resolve(null);
    if (!this.#isRunning(files)) return Promise.resolve(null);

    const gen = this.#generation;
    return this.#whenRendered(gen).then((rendered) =>
      rendered ? this.#requestRecord(target, gen, timeoutMs) : null
    );
  }

  #requestRecord(
    target: Window,
    gen: number,
    timeoutMs: number
  ): Promise<CapturedMotion | null> {
    return new Promise<CapturedMotion | null>((resolve) => {
      const timer = setTimeout(() => {
        this.#recordings.delete(gen);
        resolve(null);
      }, timeoutMs);

      this.#recordings.get(gen)?.(null);
      this.#recordings.set(gen, (captured) => {
        clearTimeout(timer);
        this.#recordings.delete(gen);
        resolve(captured);
      });

      target.postMessage(
        envelope({ type: "record", gen } satisfies HostMessage),
        this.#origin
      );
    });
  }

  /**
   * エディタ上のマウスの位置をスケッチへ渡す (ADR 0028)。座標は本体の viewport 基準
   * (`PointerEvent.clientX/Y` をそのまま渡せばよい)。
   *
   * マウスは 1 秒に 100 回以上動くことがあるので、**1 描画に 1 回へ間引く**。
   * 渡すのは最後の位置だけで、途中の位置は捨てる (スケッチも 1 フレームに 1 回しか
   * 読まない)。つながる前の位置は溜めない — 届く頃には古い。
   */
  movePointer(clientX: number, clientY: number): void {
    if (!this.#ready) return;
    const scheduled = this.#pointer !== null;
    this.#pointer = { clientX, clientY };
    if (scheduled) return;
    requestAnimationFrame(this.#flushPointer);
  }

  readonly #flushPointer = (): void => {
    const pointer = this.#pointer;
    this.#pointer = null;
    const target = this.#frame.contentWindow;
    if (pointer === null || target === null) return;

    // ランナー文書の左上を原点にして渡す。ランナーは本体の画面の配置を知らない。
    const rect = this.#frame.getBoundingClientRect();
    target.postMessage(
      envelope({
        type: "pointer",
        x: pointer.clientX - rect.left,
        y: pointer.clientY - rect.top,
      } satisfies HostMessage),
      this.#origin
    );
  };

  /** キーを、フォーカスを渡さずに表示中のスケッチへ届ける (cast の上演 — #873)。 */
  sendKey(phase: "down" | "up", key: SketchKey): void {
    if (!this.#ready) return;
    this.#frame.contentWindow?.postMessage(
      envelope({ type: "key", phase, key } satisfies HostMessage),
      this.#origin
    );
  }

  /**
   * 表示中のスケッチへフォーカスを渡す (操作モード — ADR 0031)。
   *
   * 本体が触れるのは自分の iframe 要素まで。その中のスケッチの文書へはランナーに
   * 渡してもらう (`focus`)。つながる前は何もしない — 溜めると、つながった時点で
   * 予約中の実行 (`#pending`) を押しのけてしまう。古いランナーは `focus` を捨てるので、
   * そのときはキャンバスを 1 回クリックすればよい。
   */
  focusSketch(): void {
    this.#frame.focus();
    if (!this.#ready) return;
    this.#frame.contentWindow?.postMessage(
      envelope({ type: "focus" } satisfies HostMessage),
      this.#origin
    );
  }

  dispose(): void {
    this.#abort.abort();
    this.#stallWatch?.cancel();
    this.#frame.remove();
    this.#settleRequests();
    // 画面に出るのを待っている撮影も閉じる (世代を進めて、待つ意味が無いことにする)。
    this.#generation += 1;
    this.#runFiles = null;
    this.#notifyRenderWaiters();
  }

  /**
   * 答えを待っている撮影を閉じる。放っておくと、消えたランナーの返事を待つ Promise が
   * タイムアウトまで残る。
   */
  #settleRequests(): void {
    for (const request of this.#captures.values()) request.settle(null);
    this.#captures.clear();
    for (const settle of this.#recordings.values()) settle(null);
    this.#recordings.clear();
  }

  /**
   * 世代 `gen` の実行が画面に出るまで待つ (#223)。出たら true、待ち切った・追い越された
   * (次の実行や停止で世代が進んだ)・閉じられたら false。
   *
   * 撮影を頼む時点で前の実行がまだ表にいると、ランナーはそれを撮らずに断る。ここで
   * 待つのは、断られずに**頼んだ版の描画が撮れる**ようにするため。
   */
  #whenRendered(gen: number): Promise<boolean> {
    if (this.#renderedGeneration === gen) return Promise.resolve(true);
    // 止めた後 (最後の指示が実行ではない) は、待っても描画は出てこない。
    if (this.#runGeneration !== gen) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const settle = () => {
        if (this.#renderedGeneration !== gen && this.#generation === gen)
          return;
        clearTimeout(timer);
        this.#renderWaiters.delete(settle);
        resolve(this.#renderedGeneration === gen);
      };
      const timer = setTimeout(() => {
        this.#renderWaiters.delete(settle);
        resolve(false);
      }, RENDER_WAIT_MS);
      this.#renderWaiters.add(settle);
    });
  }

  /** 最後に頼んだ実行が `files` の中身か (#334)。止めた後は何も動いていない。 */
  #isRunning(files: SketchFiles): boolean {
    return this.#runFiles !== null && sameSketchFiles(this.#runFiles, files);
  }

  /**
   * 最後に頼んだ実行が `files` の中身か (#334)。撮影モード (#891 / ADR 0135) が入る前に
   * 確かめ、違えば入れない理由を見せる ({@link capture} は黙って null を返すだけなので)。
   */
  isRunning(files: SketchFiles): boolean {
    return this.#isRunning(files);
  }

  #notifyRenderWaiters(): void {
    for (const settle of [...this.#renderWaiters]) settle();
  }

  #send(message: HostMessage): void {
    if (!this.#ready || this.#frame.contentWindow === null) {
      // 最新の指示だけを覚える。溜めても意味が無い (後の実行が前を無効にする)。
      this.#pending = message;
      return;
    }
    this.#post(message);
    if (!this.#answersPing) return;
    if (message.type === "run") this.#stallWatch?.ran();
    else if (message.type === "stop") this.#stallWatch?.stopped();
  }

  #post(message: HostMessage): void {
    this.#frame.contentWindow?.postMessage(envelope(message), this.#origin);
  }

  readonly #onMessage = (event: MessageEvent): void => {
    if (event.origin !== this.#origin) return;
    if (event.source !== this.#frame.contentWindow) return;

    const message = parseRunnerMessage(event.data);
    if (message === null) return;

    switch (message.type) {
      case "ready": {
        // 断るのは古すぎるランナーだけ。新しい版は受ける — 知らないメッセージは
        // 両側のパーサが捨てるので、追加された機能が効かないだけで実行は通る。
        if (!isSupportedRunnerVersion(message.protocolVersion)) {
          this.#options.onError?.(
            sketchMessages(pageLocale()).runnerTooOld(
              MIN_RUNNER_PROTOCOL_VERSION,
              message.protocolVersion
            )
          );
          return;
        }
        this.#ready = true;
        this.#answersPing = answersPing(message.protocolVersion);
        this.#answersLuma = answersLuma(message.protocolVersion);
        // 名乗り直したのなら、尋ねていた相手はもう居ない。
        this.#stallWatch?.cancel();
        this.#options.onReady?.();
        const pending = this.#pending;
        this.#pending = null;
        if (pending) this.#send(pending);
        return;
      }
      case "rendered":
        // 追い越された実行の答えが後から届くことは無い (ランナーが差し替えない) が、
        // 念のため古い世代では戻さない。
        if (message.gen > this.#renderedGeneration) {
          this.#renderedGeneration = message.gen;
        }
        this.#notifyRenderWaiters();
        // 前の実行が今になって出たのなら、最後の実行はまだ待つ。
        if (this.#answersPing && message.gen === this.#generation) {
          this.#stallWatch?.rendered();
        }
        this.#options.onRendered?.(message.gen);
        return;
      case "console":
        this.#options.onConsole?.(
          message.level,
          message.message,
          message.timestamp,
          message.error
        );
        return;
      case "thumbnail":
        // 待っていない世代の答えは捨てる (追い越された実行の画像)。
        this.#captures.get(message.gen)?.settle(
          message.image === null
            ? null
            : {
                image: message.image,
                layout: message.layout,
                media: message.media,
              }
        );
        return;
      case "motion":
        // 待っていない世代の答えは捨てる (追い越された実行の動画)。
        this.#recordings.get(message.gen)?.(
          message.video === null
            ? null
            : { video: message.video, media: message.media }
        );
        return;
      case "shortcut":
        // 送り主は上で確かめた (今のランナーの window)。動作の種類はパーサが絞った。
        this.#options.onShortcut?.(message.action);
        return;
      case "luma":
        this.#options.onLuma?.(message.luma);
        return;
      case "pong":
        this.#stallWatch?.ponged();
        return;
      case "activity":
        this.#options.onActivity?.();
        return;
      case "permission-blocked":
        this.#options.onPermissionBlocked?.(message.features);
        return;
      case "canvas-fixed":
        this.#options.onCanvasFixed?.(message.setting);
        return;
      case "external-host":
        this.#options.onExternalHost?.(message.host);
        return;
      case "assets-missing":
        this.#options.onAssetsMissing?.(message.count);
        return;
    }
  };
}
