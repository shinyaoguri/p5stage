/**
 * 撮影モード (#891 / ADR 0134・0135)。作品情報のパネルの「サムネイル」から入り、実行
 * プレビューの上を枠と案内の覆いが覆う。押すとそのコマ、長押しで動き (固定
 * `MOTION_DURATION_MS`) をサムネイルとして登録する。
 *
 * - 覆いは本体の要素で、`#stage` のすぐ後ろの兄弟 (層) に置き、`#stage` と同じ矩形に合わせる。
 *   `#stage` の子にしないのは、`#stage` が画面の移り変わりの名前 (`view-transition-name`) で
 *   重なりの文脈を作り、子が透過エディタ (z-index 10) より上に出られないため。押す操作は
 *   覆いが受け、作品には届かない (クリックで描画が変わる作品も崩れない)。iframe には何も
 *   足さない (要件 5.1)
 * - 押した瞬間にコマを頼む。長押し (`LONG_PRESS_MS`) と決まったら、その瞬間から動きを撮る。
 *   長押しで撮った動きは、押した瞬間のコマと一緒に登録する — 一覧のカードは静止画を動画の
 *   poster にするので、絵と動きを揃える
 * - Esc・覆いの「やめる」・もう一度「サムネイル」で抜ける。撮ったら抜け、撮った 1 枚を右下に
 *   短く出す。失敗はトーストで知らせる (作者が自分で押した操作なので黙らない)
 * - 取り消しは置かない (撮り直せば差し替わる)。セルフタイマーも置かない
 *
 * 入れるかどうかの判断と録画の経過の表示は `thumbnail-capture-plan.ts`。
 */

import "../../styles/thumbnail-capture.css";

import { MOTION_DURATION_MS } from "@p5stage/shared";

import type { CapturedThumbnail } from "../preview-host";
import {
  CONFIRM_MS,
  LONG_PRESS_MS,
  recordingProgress,
} from "./thumbnail-capture-plan";
import type { ThumbnailUploadResult } from "./thumbnail-uploader";

/** 撮影モードの段階。覆いの `data-state` に出す (E2E と CSS が見る)。 */
export type CaptureState = "off" | "ready" | "recording" | "saving";

export interface ThumbnailCaptureOptions {
  /** 覆いを置く実行プレビューの器 (`#stage`)。 */
  readonly stage: HTMLElement;
  /** 入れない理由。入れるなら null。 */
  blockedReason(): string | null;
  /** 今出ているコマを撮る。撮れなければ null (`PreviewHost.capture`)。 */
  capturePhoto(): Promise<CapturedThumbnail | null>;
  /** 今出ている実行の動きを撮る。撮れなければ null (`PreviewHost.record`)。 */
  recordMotion(): Promise<Blob | null>;
  /** 撮ったコマを登録する。 */
  registerPhoto(captured: CapturedThumbnail): Promise<ThumbnailUploadResult>;
  /** 撮った動きを登録する (コマを登録できた後に呼ぶ)。 */
  registerMotion(video: Blob): Promise<ThumbnailUploadResult>;
  /** 撮れなかった (canvas が無い・汚れている)。次に実行するまで入れない理由に出す。 */
  onUncapturable(): void;
  /** 出入りした・段階が変わった (パネルの「サムネイル」の押下表示)。 */
  onStateChange(state: CaptureState): void;
  /** 知らせ (トースト)。 */
  notify(message: string, type: "success" | "error" | "info"): void;
}

const UNCAPTURABLE =
  "撮影できませんでした。canvas が無い・外の画像で汚れている作品は撮れません";
const MOTION_SECONDS = MOTION_DURATION_MS / 1000;

export class ThumbnailCapture {
  readonly #options: ThumbnailCaptureOptions;
  /** `#stage` と同じ矩形に置く層。覆いと撮った後の確認を持つ。 */
  readonly #layer: HTMLElement;
  readonly #overlay: HTMLElement;
  readonly #progressLabel: HTMLElement;
  readonly #progressBar: HTMLElement;
  readonly #done: HTMLElement;
  readonly #doneImage: HTMLImageElement;
  readonly #doneText: HTMLElement;

  #state: CaptureState = "off";
  /** 押している指 (長押しの見極めの間だけ)。 */
  #press: {
    readonly pointerId: number;
    readonly photo: Promise<CapturedThumbnail | null>;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  #doneTimer: ReturnType<typeof setTimeout> | null = null;
  #doneUrl: string | null = null;

  constructor(options: ThumbnailCaptureOptions) {
    this.#options = options;

    this.#overlay = document.createElement("div");
    this.#overlay.className = "thumbnail-capture";
    this.#overlay.id = "thumbnail-capture";
    this.#overlay.hidden = true;
    this.#overlay.tabIndex = -1;
    this.#overlay.dataset.state = "off";
    // 中に「やめる」のボタンを持つので、覆い自体はボタンにしない。キーボードでは
    // Enter / Space がそのコマを撮る (長押しはポインタだけ)。
    this.#overlay.setAttribute("role", "group");
    this.#overlay.setAttribute(
      "aria-label",
      `撮影モード: 押すとこのコマ、長押しで動き (${MOTION_SECONDS} 秒) をサムネイルにする。Enter でこのコマ、Esc で抜ける`
    );

    const guide = document.createElement("p");
    guide.className = "thumbnail-capture-guide";
    const guideText = document.createElement("span");
    guideText.textContent = `押すとこのコマ · 長押しで動き (${MOTION_SECONDS} 秒) · Esc で抜ける`;
    const exit = document.createElement("button");
    exit.type = "button";
    exit.className = "button button-dense";
    exit.id = "thumbnail-capture-exit";
    exit.textContent = "やめる";
    // 覆いの押す操作 (撮影) に渡さない。
    exit.addEventListener("pointerdown", (event) => event.stopPropagation());
    exit.addEventListener("click", (event) => {
      event.stopPropagation();
      this.exit();
    });
    guide.replaceChildren(guideText, exit);

    const recording = document.createElement("div");
    recording.className = "thumbnail-capture-recording";
    recording.setAttribute("role", "status");
    const mark = document.createElement("span");
    mark.className = "thumbnail-capture-mark";
    mark.ariaHidden = "true";
    this.#progressLabel = document.createElement("span");
    this.#progressLabel.className = "thumbnail-capture-meta";
    this.#progressBar = document.createElement("span");
    this.#progressBar.className = "thumbnail-capture-bar";
    this.#progressBar.ariaHidden = "true";
    this.#progressBar.appendChild(document.createElement("span"));
    recording.replaceChildren(
      mark,
      document.createTextNode("動きを撮っています"),
      this.#progressLabel,
      this.#progressBar
    );

    this.#overlay.replaceChildren(guide, recording);
    this.#overlay.addEventListener("pointerdown", this.#onPointerDown);
    this.#overlay.addEventListener("pointerup", this.#onPointerUp);
    this.#overlay.addEventListener("pointercancel", this.#onPointerCancel);
    // 長押しで出る文脈メニュー (タッチ・右クリック) を覆いの上では出さない。
    this.#overlay.addEventListener("contextmenu", (event) =>
      event.preventDefault()
    );

    this.#done = document.createElement("div");
    this.#done.className = "thumbnail-capture-done";
    this.#done.id = "thumbnail-capture-done";
    this.#done.hidden = true;
    this.#done.setAttribute("role", "status");
    this.#doneImage = document.createElement("img");
    this.#doneImage.alt = "撮った画面";
    this.#doneText = document.createElement("p");
    this.#done.replaceChildren(this.#doneImage, this.#doneText);

    this.#layer = document.createElement("div");
    this.#layer.className = "thumbnail-capture-layer";
    this.#layer.replaceChildren(this.#overlay, this.#done);
    options.stage.parentElement?.insertBefore(
      this.#layer,
      options.stage.nextSibling
    );
    // 並べ方 (重ね・分割・狭い画面の分割) と仕切りのドラッグで `#stage` の矩形が変わる。
    // 置き場の規則を CSS で写さず、測って合わせる。
    new ResizeObserver(() => this.#place()).observe(options.stage);
    this.#place();

    window.addEventListener("keydown", this.#onKeyDown, { capture: true });
    // 投影表示 (全画面) に入ったら抜ける。作品情報のパネルも案内も見えなくなるため。
    document.addEventListener("fullscreenchange", () => {
      if (this.#state === "ready") this.exit();
    });
  }

  /** 層を `#stage` と同じ矩形に置く (同じ親の中の位置)。 */
  #place(): void {
    const stage = this.#options.stage;
    this.#layer.style.top = `${stage.offsetTop}px`;
    this.#layer.style.left = `${stage.offsetLeft}px`;
    this.#layer.style.width = `${stage.offsetWidth}px`;
    this.#layer.style.height = `${stage.offsetHeight}px`;
  }

  /** 撮影モードの段階。 */
  get state(): CaptureState {
    return this.#state;
  }

  /** 撮影モードの間 (撮っている・登録している間を含む)。 */
  get active(): boolean {
    return this.#state !== "off";
  }

  /** 入る。入れなければ理由を知らせて false。 */
  enter(): boolean {
    if (this.#state !== "off") return true;
    const reason = this.#options.blockedReason();
    if (reason !== null) {
      this.#options.notify(reason, "info");
      return false;
    }
    this.#hideDone();
    this.#place();
    this.#setState("ready");
    this.#overlay.hidden = false;
    // Esc を受けられるよう、フォーカスを覆いへ移す (作品の中にあると本体へ届かない)。
    this.#overlay.focus({ preventScroll: true });
    return true;
  }

  /** 抜ける。撮っている・登録している間は、終わってから自分で抜ける。 */
  exit(): void {
    if (this.#state === "recording" || this.#state === "saving") return;
    this.#cancelPress();
    this.#leave();
  }

  /**
   * 入れない状態になったら抜ける (保存していない変更ができた・別の中身を実行した)。
   * 撮っている間は止めない — 撮った後の登録で版が食い違えば、受け取りが断って知らせる。
   */
  refresh(): void {
    if (this.#state !== "ready") return;
    const reason = this.#options.blockedReason();
    if (reason === null) return;
    this.exit();
    this.#options.notify(reason, "info");
  }

  #setState(state: CaptureState): void {
    this.#state = state;
    this.#overlay.dataset.state = state;
    this.#options.onStateChange(state);
  }

  #leave(): void {
    this.#overlay.hidden = true;
    this.#setState("off");
  }

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (this.#state !== "ready") return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.exit();
      return;
    }
    // 覆いにフォーカスがあるときの Enter / Space は、そのコマを撮る。
    if (
      (event.key === "Enter" || event.key === " ") &&
      document.activeElement === this.#overlay &&
      this.#press === null
    ) {
      event.preventDefault();
      event.stopPropagation();
      void this.#takePhoto(this.#options.capturePhoto());
    }
  };

  readonly #onPointerDown = (event: PointerEvent): void => {
    if (this.#state !== "ready" || this.#press !== null) return;
    // 主ボタンだけ (右クリックで撮らない)。
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    this.#overlay.setPointerCapture(event.pointerId);
    // 押した瞬間のコマを頼む。短く離せばこれを、長押しなら動きと一緒にこれを登録する。
    const photo = this.#options.capturePhoto();
    const timer = setTimeout(() => {
      this.#press = null;
      void this.#recordMotion(photo);
    }, LONG_PRESS_MS);
    this.#press = { pointerId: event.pointerId, photo, timer };
  };

  readonly #onPointerUp = (event: PointerEvent): void => {
    const press = this.#press;
    if (press === null || press.pointerId !== event.pointerId) return;
    clearTimeout(press.timer);
    this.#press = null;
    void this.#takePhoto(press.photo);
  };

  readonly #onPointerCancel = (event: PointerEvent): void => {
    if (this.#press?.pointerId !== event.pointerId) return;
    // 押している途中でスクロールなどに取られた。撮らずにモードに留まる。
    this.#cancelPress();
  };

  #cancelPress(): void {
    if (this.#press === null) return;
    clearTimeout(this.#press.timer);
    this.#press = null;
  }

  async #takePhoto(photo: Promise<CapturedThumbnail | null>): Promise<void> {
    this.#setState("saving");
    const captured = await photo;
    this.#leave();
    if (captured === null) {
      this.#options.onUncapturable();
      this.#options.notify(UNCAPTURABLE, "error");
      return;
    }
    const result = await this.#options.registerPhoto(captured);
    if (!result.ok) {
      this.#options.notify(result.message, "error");
      return;
    }
    this.#showDone(captured.image, "このコマをサムネイルにしました");
  }

  async #recordMotion(photo: Promise<CapturedThumbnail | null>): Promise<void> {
    this.#setState("recording");
    const started = performance.now();
    let frame = 0;
    const tick = () => {
      const progress = recordingProgress(
        performance.now() - started,
        MOTION_DURATION_MS
      );
      this.#progressLabel.textContent = progress.label;
      this.#progressBar.style.setProperty(
        "--capture-progress",
        String(progress.ratio)
      );
      frame = requestAnimationFrame(tick);
    };
    tick();

    const [video, captured] = await Promise.all([
      this.#options.recordMotion(),
      photo,
    ]);
    cancelAnimationFrame(frame);
    this.#setState("saving");
    this.#leave();

    if (captured === null || video === null) {
      if (captured === null) this.#options.onUncapturable();
      this.#options.notify(
        captured === null ? UNCAPTURABLE : "動きを撮れませんでした",
        "error"
      );
      return;
    }
    const still = await this.#options.registerPhoto(captured);
    if (!still.ok) {
      this.#options.notify(still.message, "error");
      return;
    }
    const motion = await this.#options.registerMotion(video);
    if (!motion.ok) {
      this.#options.notify(
        `コマはサムネイルにしましたが、${motion.message}`,
        "error"
      );
      this.#showDone(captured.image, "このコマをサムネイルにしました");
      return;
    }
    this.#showDone(
      captured.image,
      `動き (${MOTION_SECONDS} 秒) をサムネイルにしました`
    );
  }

  #showDone(image: Blob, text: string): void {
    this.#hideDone();
    this.#doneUrl = URL.createObjectURL(image);
    this.#doneImage.src = this.#doneUrl;
    this.#doneText.textContent = text;
    this.#done.hidden = false;
    this.#doneTimer = setTimeout(() => this.#hideDone(), CONFIRM_MS);
  }

  #hideDone(): void {
    if (this.#doneTimer !== null) clearTimeout(this.#doneTimer);
    this.#doneTimer = null;
    this.#done.hidden = true;
    this.#doneImage.removeAttribute("src");
    if (this.#doneUrl !== null) URL.revokeObjectURL(this.#doneUrl);
    this.#doneUrl = null;
  }
}
