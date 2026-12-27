/**
 * ランナー文書のエントリ。
 *
 * 本体 (別オリジン) とは postMessage だけでやり取りし、スケッチの合成・実行・
 * 差し替えはこの文書の中で完結させる (ADR 0007)。本体のコードは他者コードに触れない。
 */

import {
  ACTIVITY_INTERVAL_MS,
  CAPTURE_MEDIA,
  ENTRY_FILE,
  PROTOCOL_VERSION,
  envelope,
  getTransition,
  parseCaptureMedia,
  parseFixedCanvasSetting,
  parseGatedFeatures,
  parseHostMessage,
  parseHostName,
  shortcutAction,
  type AssetUrls,
  type CaptureMedia,
  type ConsoleLevel,
  type GatedFeature,
  type RunnerMessage,
  type RunnerShortcut,
  type ShortcutAction,
  type SketchFiles,
  type TransitionRequest,
} from "@p5stage/shared";

import { buildSketchHtml, MissingEntryFileError } from "./build-html";
import { captureSketch } from "./capture";
import { locateError, parseRawError } from "./error-origin";
import { runnerLanguage } from "./language";
import {
  activityBridgeScript,
  consoleBridgeScript,
  fileLoaderBridgeScript,
  mediaUseBridgeScript,
  networkBridgeScript,
  permissionBridgeScript,
  projectionBridgeScript,
  shortcutBridgeScript,
} from "./bridge-scripts";
import {
  createFileServer,
  type FileServer,
  type PreparedFiles,
} from "./file-server";
import { LumaReader } from "./luma-reader";
import { recordSketch } from "./record";
import { readParentOrigin } from "./parent-origin";
import { relayKey } from "./key-relay";
import { PointerRelay } from "./pointer-relay";
import { SketchStage } from "./sketch-stage";
import { storeAssets, type StoredAssets } from "./stored-assets";
import { buildRuntimeUrlMap } from "./virtual-files";
import { trailingThrottle } from "./trailing-throttle";

/**
 * 表示中の実行が、撮影を頼まれた世代ではなかったときの理由 (#223)。本体は
 * その世代が表示されてから頼むので、届くのは頼んだ直後に実行し直したときなど。
 */
const STALE_GENERATION_REASON = "表示中の実行が撮影を頼まれた版ではありません";

const CONSOLE_LEVELS: readonly ConsoleLevel[] = [
  "log",
  "info",
  "warn",
  "error",
  "debug",
];

/** 知らせる外部のホストの上限。作品が呼び先を変え続けても溢れさせない (#835)。 */
const MAX_EXTERNAL_HOSTS = 10;

/** スケッチが名乗った種別を既知の値へ丸める (本体のパーサに弾かれないように)。 */
function toConsoleLevel(value: unknown): ConsoleLevel {
  return CONSOLE_LEVELS.includes(value as ConsoleLevel)
    ? (value as ConsoleLevel)
    : "log";
}

/**
 * 実行時に名前を引く表。アセット (配信 URL) の上にコードのファイルを重ねる。
 *
 * 同じ名前が両方にあるとどちらが返るか決まらないので、保存経路が名前の衝突を
 * 断っている (3-2)。それでも重ね順を決めておくのは、**手元で書いている途中**の
 * 構成にも実行が要るため。中身が手元にあるコードのファイルを勝たせる。
 */
function buildRuntimeUrls(
  fileUrls: ReadonlyMap<string, string>,
  assets: AssetUrls
): Map<string, string> {
  const urls = new Map<string, string>(Object.entries(assets));
  for (const [name, url] of fileUrls) urls.set(name, url);
  return urls;
}

/**
 * スケッチの中で押されたショートカットを、本体へ送る形にする (ADR 0031 / 0032)。
 *
 * 操作モードの切り替えは、スケッチにフォーカスがある = 操作モードの最中なので
 * 「戻る」の意味しか持たない (分割表示の間は本体がこれを捨てる)。
 */
function toRunnerShortcut(action: ShortcutAction): RunnerShortcut {
  return action === "toggle-interact" ? "exit-interact" : action;
}

/** 撮った文書が使った入力を、撮影の答えに載せる並びにする (#1042)。分からなければ null。 */
function usedMedia(
  used: ReadonlySet<CaptureMedia> | null
): readonly CaptureMedia[] | null {
  return used === null
    ? null
    : CAPTURE_MEDIA.filter((media) => used.has(media));
}

/** ブリッジから届いた動作の名前のうち、知っているもの。 */
const SHORTCUT_ACTIONS: readonly string[] = [
  "toggle-interact",
  "toggle-split",
  "run",
  "save",
] satisfies readonly ShortcutAction[];

function main(): void {
  // 構成ミスは黙って動かないより、ランナーを直接開いたときに読める形で出す。
  let webOrigin: string;
  try {
    webOrigin = readParentOrigin();
  } catch (error) {
    const notice = document.createElement("p");
    notice.className = "notice";
    notice.textContent = String(error instanceof Error ? error.message : error);
    document.body.appendChild(notice);
    return;
  }

  const toHost = (message: RunnerMessage): void => {
    window.parent.postMessage(envelope(message), webOrigin);
  };

  const report = (level: ConsoleLevel, message: string): void => {
    toHost({ type: "console", level, message, timestamp: Date.now() });
  };

  /**
   * 見る人が作品の上で手を動かした (#505)。
   *
   * スケッチのブリッジも絞って送ってくるが、そこで動いているのは他者のコードが触れる
   * 文書なので、本体へ渡す前にここでも `ACTIVITY_INTERVAL_MS` に 1 回まで絞る。
   * 間隔の内に来た最後の知らせは落とさず、間隔が明けたら送る (#527 — 本体は、作品の上に
   * ポインタがあることをこの知らせでしか知れない)。
   */
  const reportActivity = trailingThrottle(
    () => toHost({ type: "activity" }),
    ACTIVITY_INTERVAL_MS
  );

  /**
   * 作品が使おうとして断られた機能 (#627)。本体へは機能ごとに 1 回だけ知らせる
   * (作品が呼び続けても溢れさせない)。実行し直したら数え直す。
   */
  const blockedFeatures = new Set<GatedFeature>();
  const reportBlocked = (features: readonly GatedFeature[]): void => {
    const fresh = features.filter((feature) => !blockedFeatures.has(feature));
    if (fresh.length === 0) return;
    for (const feature of fresh) blockedFeatures.add(feature);
    toHost({ type: "permission-blocked", features: fresh });
  };

  /**
   * スケッチのファイルの配り方 (ADR 0096)。Service Worker が使えなければ blob URL に倒す。
   *
   * 選び終わるのを待ってから `ready` を送ると、その間ずっと本体が実行を頼めない。
   * 先に `ready` を返し、実行の側で選び終わるのを待つ。
   */
  const fileServer: Promise<FileServer> = createFileServer().then(
    ({ server, fallbackReason }) => {
      if (fallbackReason !== null) {
        // 本体のコンソールには出さない — 作者が直せることではなく、劣るのは
        // ファイルの中の相対参照だけ。読めなかった参照はブリッジが個別に知らせる。
        console.warn(`ファイルを blob URL で配ります: ${fallbackReason}`);
      }
      return server;
    }
  );

  /** 世代 → 上演の前に揃えた素材 (#835)。 */
  const storedAssets = new Map<number, StoredAssets>();
  /** 上演の作品が通信した外部のホスト。ホストごとに 1 回だけ、上限まで知らせる (#835)。 */
  const externalHosts = new Set<string>();
  /** 配り先の URL → ファイル名。エラーの起きた場所を作者のファイル名で知らせる (#1294)。 */
  const fileNames = new Map<string, string>();
  const servedUrlsOf = new Map<number, readonly string[]>();

  /**
   * 世代の配り先を片付ける。
   *
   * 演出の間は新旧 2 つのスケッチが同時に生きているため、「次の実行が始まったら
   * 前の分を捨てる」ではまだ表示中の文書から資源を取り上げてしまう。解放は
   * ステージが「そのフレームは降りた」と知らせてきた時点に合わせる。
   */
  const releaseFileUrls = (generation: number): void => {
    storedAssets.get(generation)?.release();
    storedAssets.delete(generation);
    for (const url of servedUrlsOf.get(generation) ?? []) fileNames.delete(url);
    servedUrlsOf.delete(generation);
    void fileServer.then((server) => server.release(generation));
  };

  const language = runnerLanguage(window.location.hash);
  const stage = new SketchStage(document.body, {
    onRetired: releaseFileUrls,
    language,
  });
  const pointer = new PointerRelay();
  const lumaReader = new LumaReader();
  /** ⌘/Ctrl + S を保存として本体へ中継するか (#1296)。最後の実行の指示に従う。 */
  let relaySave = false;

  const run = async (
    generation: number,
    files: SketchFiles,
    assets: AssetUrls,
    transition: TransitionRequest | null,
    projected: boolean,
    relaysSave: boolean
  ): Promise<void> => {
    const server = await fileServer;
    let stored: StoredAssets | null = null;
    if (projected) {
      stored = await storeAssets(assets);
      storedAssets.set(generation, stored);
    }
    let prepared: PreparedFiles;
    try {
      prepared = await server.prepare(generation, files, assets, stored?.blobs);
    } catch (error) {
      releaseFileUrls(generation);
      report(
        "error",
        `${
          language === "en"
            ? "Couldn't prepare the sketch's files"
            : "スケッチのファイルを用意できませんでした"
        }: ${String(error)}`
      );
      return;
    }
    // 準備の間に、より新しい実行か停止が届いていた (#779)。画面に出さずに捨てる。
    if (!stage.accepts(generation)) {
      releaseFileUrls(generation);
      return;
    }
    if (stored !== null && stored.missing > 0) {
      toHost({ type: "assets-missing", count: stored.missing });
    }
    const assetUrls = stored?.urls ?? assets;
    for (const [name, url] of prepared.servedUrls) fileNames.set(url, name);
    servedUrlsOf.set(generation, [...prepared.servedUrls.values()]);
    // 解放するのは配り方が用意した分だけ。アセットの URL は配信先を指しているので
    // 実行の終わりに手放すものが無い。
    const rewriteUrls = buildRuntimeUrls(prepared.rewriteUrls, assetUrls);
    const servedUrls = buildRuntimeUrls(prepared.servedUrls, assetUrls);
    // 文書の基準 URL。`<base>` を差し込むならそれが、差し込まなければ
    // srcdoc が受け継ぐランナー文書の URL が、相対参照の基準になる。
    const baseUrl = prepared.baseHref ?? document.baseURI;
    let html: string;
    try {
      html = buildSketchHtml(files, {
        baseHref: prepared.baseHref,
        headScripts: [
          // ショートカットの中継はスケッチのコードより先に聞き始める (ADR 0031)。
          shortcutBridgeScript(window.location.origin, relaysSave),
          activityBridgeScript(window.location.origin, ACTIVITY_INTERVAL_MS),
          // 作品のコードより先に包む (#627)。後から包むと、読み込み時に呼んだ分を逃す。
          permissionBridgeScript(window.location.origin),
          // カメラ・マイクを使ったことも同じく先に包んで聞く (#1042)。
          mediaUseBridgeScript(window.location.origin),
          // 上演の固定 (#1334)。作品と p5 が canvas を作る前に効かせる。
          ...(projected
            ? [
                projectionBridgeScript(window.location.origin),
                networkBridgeScript(window.location.origin),
              ]
            : []),
          consoleBridgeScript(window.location.origin, language),
          fileLoaderBridgeScript(buildRuntimeUrlMap(servedUrls, baseUrl)),
        ],
        resolveFileUrl: (name) => rewriteUrls.get(name) ?? null,
      });
    } catch (error) {
      releaseFileUrls(generation);
      report(
        "error",
        error instanceof MissingEntryFileError
          ? language === "en"
            ? `${ENTRY_FILE} is missing`
            : error.message
          : `${
              language === "en"
                ? "Couldn't build the sketch"
                : "スケッチを組み立てられませんでした"
            }: ${String(error)}`
      );
      return;
    }

    // 差し替えの失敗を無視して続けると、本体からは「実行したのに応答が無い」に見える。
    const swapped = await stage
      .run(html, generation, {
        transition:
          transition === null
            ? null
            : (getTransition(transition.id)?.plan ?? null),
        durationMs: transition?.durationMs ?? 0,
        // 演出の完了ではなく、画面に出た時点で本体へ返す。
        onSwapped: () => toHost({ type: "rendered", gen: generation }),
      })
      .catch((error: unknown) => {
        report(
          "error",
          `${
            language === "en"
              ? "Couldn't show the new run"
              : "スケッチを差し替えられませんでした"
          }: ${String(error)}`
        );
        return false;
      });

    // 追い越された実行。画面に出ないまま終わるので、ここで捨てる
    // (画面に出た実行の解放は onRetired が受け持つ)。
    if (!swapped) releaseFileUrls(generation);
  };

  window.addEventListener("message", (event: MessageEvent) => {
    // スケッチ (同一オリジンの子フレーム) からの転送。
    if (event.origin === window.location.origin) {
      if (!stage.isSketchWindow(event.source)) return;
      const data = event.data as {
        source?: unknown;
        kind?: unknown;
        action?: unknown;
        level?: unknown;
        message?: unknown;
        timestamp?: unknown;
        error?: unknown;
        features?: unknown;
        setting?: unknown;
        host?: unknown;
      };
      if (data?.source !== "p5stage-sketch") return;
      // 見る人の手の知らせ (#505)。中身は持たない。
      if (data.kind === "activity") {
        reportActivity();
        return;
      }
      // カメラ・マイクを使おうとした (#1042)。本体へはすぐ送らず、撮影の答えに載せる。
      if (data.kind === "media-used") {
        const media = parseCaptureMedia(data.features);
        if (media !== null) stage.noteMedia(event.source, media);
        return;
      }
      // 委譲されていない機能で断られた (#627)。知っている機能だけを本体へ渡す。
      if (data.kind === "permission-blocked") {
        const features = parseGatedFeatures(data.features);
        if (features !== null) reportBlocked(features);
        return;
      }
      // 上演の固定と違う指定をした (#1334)。
      if (data.kind === "canvas-fixed") {
        const setting = parseFixedCanvasSetting(data.setting);
        if (setting !== null) toHost({ type: "canvas-fixed", setting });
        return;
      }
      // 上演の作品が外部と通信した (#835)。
      if (data.kind === "external-host") {
        const host = parseHostName(data.host);
        if (
          host === null ||
          externalHosts.has(host) ||
          externalHosts.size >= MAX_EXTERNAL_HOSTS
        ) {
          return;
        }
        externalHosts.add(host);
        toHost({ type: "external-host", host });
        return;
      }
      // ショートカットの中継 (ADR 0031)。知っている動作だけを本体の言葉に直して送る。
      if (data.kind === "shortcut") {
        if (
          typeof data.action === "string" &&
          SHORTCUT_ACTIONS.includes(data.action)
        ) {
          toHost({
            type: "shortcut",
            action: toRunnerShortcut(data.action as ShortcutAction),
          });
        }
        return;
      }
      const error = parseRawError(data.error);
      toHost({
        type: "console",
        level: toConsoleLevel(data.level),
        message: String(data.message),
        timestamp:
          typeof data.timestamp === "number" ? data.timestamp : Date.now(),
        ...(error === null ? {} : { error: locateError(error, fileNames) }),
      });
      return;
    }

    // 本体からの指示。オリジンと送信元の両方を確かめる。
    if (event.origin !== webOrigin) return;
    if (event.source !== window.parent) return;

    const message = parseHostMessage(event.data);
    if (message === null) return;

    switch (message.type) {
      case "run":
        blockedFeatures.clear();
        externalHosts.clear();
        relaySave = message.relaySave === true;
        void run(
          message.gen,
          message.files,
          message.assets,
          message.transition,
          message.projected === true,
          relaySave
        );
        return;
      case "stop":
        stage.stop(message.gen);
        return;
      case "pointer":
        pointer.move(stage.activeFrame(), message.x, message.y);
        return;
      case "key":
        relayKey(stage.activeFrame(), message.phase, message.key);
        return;
      case "focus": {
        // 本体が渡せるのはこの文書までで、スケッチの文書へは届かない。表示中の
        // スケッチへ渡し、キーで操作するスケッチがクリック無しで入力を受けられる
        // ようにする (ADR 0031)。
        const frame = stage.activeFrame();
        frame?.focus();
        frame?.contentWindow?.focus();
        return;
      }
      case "ping":
        // 届いた時点で答える。作品の実行や撮影の状態には依らない (#586)。
        toHost({ type: "pong" });
        return;
      case "luma":
        lumaReader.request(
          () => stage.activeDocument(),
          (luma) => toHost({ type: "luma", luma })
        );
        return;
      case "capture": {
        // 撮れなくても答える。返事をしないと、本体はサムネイルを知らない
        // 古いランナーと区別が付かず、タイムアウトまで待つことになる。
        //
        // 表示中の実行が頼まれた世代でなければ撮らない (#223)。まだ前の実行が表示
        // されている (新しい実行を読み込み中) か、もう次の実行に替わった — どちらの画像も
        // 頼まれた版の姿ではない。
        if (stage.activeGeneration() !== message.gen) {
          toHost({
            type: "thumbnail",
            gen: message.gen,
            image: null,
            reason: STALE_GENERATION_REASON,
            layout: null,
            media: null,
          });
          return;
        }
        // 撮る文書が使った入力 (#1042)。撮り始めに掴み、答える時点の中身を載せる —
        // 撮っている間に使い始めた分も「使った」にする。
        const used = stage.mediaInUse();
        void captureSketch(stage.activeDocument()).then((result) => {
          toHost({
            type: "thumbnail",
            gen: message.gen,
            image: result.image,
            reason: result.reason,
            layout: result.layout,
            media: usedMedia(used),
          });
        });
        return;
      }
      case "record": {
        // 動くサムネイル (ADR 0042)。`capture` と同じく、撮れなくても答える。
        // 撮影の途中で再実行が表示を差し替えたら打ち切る — 撮っているのは保存が
        // 着地した版の姿で、書き換えた後のフレームを混ぜない。
        // 撮り始める時点で表示中の実行が頼まれた世代かを見るのは `capture` と同じ
        // (#223)。途中で差し替わったら打ち切るのは `isCurrent` が受け持つ。
        if (stage.activeGeneration() !== message.gen) {
          toHost({
            type: "motion",
            gen: message.gen,
            video: null,
            reason: STALE_GENERATION_REASON,
            media: null,
          });
          return;
        }
        const doc = stage.activeDocument();
        // 使った入力も `capture` と同じく、撮り始めに掴んで答える時点の中身を載せる (#1047)。
        // 録画の途中でカメラを使い始めた作品も「使った」になる。
        const used = stage.mediaInUse();
        void recordSketch(doc, {
          isCurrent: () => stage.activeDocument() === doc,
        }).then((result) => {
          toHost({
            type: "motion",
            gen: message.gen,
            video: result.video,
            reason: result.reason,
            media: usedMedia(used),
          });
        });
        return;
      }
    }
  });

  // スケッチの外 (演出の途中・スケッチが無い) で動いた手も同じく知らせる (#505)。
  // スケッチの上の動きはスケッチの文書に届き、ここには来ない。
  let lastPointer: { x: number; y: number } | null = null;
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!event.isTrusted) return;
      const moved =
        lastPointer === null ||
        lastPointer.x !== event.screenX ||
        lastPointer.y !== event.screenY;
      lastPointer = { x: event.screenX, y: event.screenY };
      if (moved) reportActivity();
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (event.isTrusted) reportActivity();
    },
    { capture: true, passive: true }
  );

  // フォーカスがスケッチではなくランナーの文書にある間 (スケッチを渡す前・スケッチが
  // 無い) のショートカット。スケッチの中ではブリッジが中継するので、ここには来ない。
  window.addEventListener(
    "keydown",
    (event) => {
      const action = shortcutAction(event);
      if (action === null) return;
      if (action === "save" && !relaySave) return;
      event.preventDefault();
      if (action === "save" && event.repeat) return;
      toHost({ type: "shortcut", action: toRunnerShortcut(action) });
    },
    true
  );

  toHost({ type: "ready", protocolVersion: PROTOCOL_VERSION });
}

main();
