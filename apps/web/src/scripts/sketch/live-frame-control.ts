/**
 * 作業中だけの画像 (#919 / ADR 0144) の、エディタでの切り替えと案内。
 *
 * - **切り替え**: 帯の左のカメラのボタン。画像を見せられる間 (スタジオに作業中を見せている間)
 *   だけ出し、書いている間も帯と一緒に沈めない (`styles/live-frame-control.css`) — カメラを使う
 *   作品を動かし始めたときに、探さなくても目に入るように。押すとその場で止まり、今の画像が消える。
 *   「この回はスタジオに見せない」(#859) とは別で、作業中は見せたまま画像だけを止められる
 * - **案内**: 初めて見せるときに 1 度だけ出す帯。誰に見えるか・カメラの映像も映ること・止め方を
 *   言う。読んだことは端末に、利用者ごとに覚える (授業で端末を共有しても、次の人にはまた出る)
 *
 * 既定は見せる (#919 の決定)。ただし初めての人には、案内を出してから `NOTICE_GRACE_MS` の間は
 * 撮らない — 読み終える前に 1 枚目が送られないように。閉じれば待たずに始まる。
 */

import "../../styles/live-frame-control.css";

import {
  LIVE_FRAME_NOTICE,
  LIVE_FRAME_NOTICE_OFF_LABEL,
  LIVE_FRAME_NOTICE_OK_LABEL,
  LIVE_FRAME_RESUME_LABEL,
  LIVE_FRAME_STOP_LABEL,
} from "../../lib/studios/share-work";
import {
  makeToolbarButton,
  setToolbarButtonIcon,
  setToolbarButtonLabel,
} from "../ui/toolbar-button";

/** 案内を出してから、閉じられなくても撮り始めるまでの待ち。 */
export const NOTICE_GRACE_MS = 10_000;

/** 今の見せ方。 */
export interface LiveFrameSharing {
  /** 公開のライブ中 (`onAir`) / スタジオのライブ中か。繋がっていなければどちらも false。 */
  readonly onAir: boolean;
  readonly onAirStudio: boolean;
  /** スタジオのライブが自動で立った回か (#859)。 */
  readonly onAirAuto: boolean;
  /** スタジオに結び付いた作品か。 */
  readonly studioTied: boolean;
  /** このタブで「この回はスタジオに見せない」を選んでいるか。 */
  readonly studioShareOff: boolean;
}

/**
 * 画像を見せられる状態か (切り替えを出すか)。サーバ側の `acceptsLiveFrames` (作者の止め方) と
 * `planLiveFrameUpload` (見せる相手がいるか) に合わせる。
 */
export function canShareLiveFrame(sharing: LiveFrameSharing): boolean {
  if (sharing.onAirStudio && !sharing.onAirAuto) return true;
  if (sharing.studioShareOff) return false;
  return sharing.onAirStudio || (sharing.onAir && sharing.studioTied);
}

/** 案内を読んだことを覚える鍵。 */
export function liveFrameNoticeKey(login: string): string {
  return `p5stage:live-frame-notice:${login}`;
}

function readNoticed(login: string): boolean {
  try {
    return window.localStorage.getItem(liveFrameNoticeKey(login)) === "1";
  } catch {
    return false;
  }
}

function writeNoticed(login: string): void {
  try {
    window.localStorage.setItem(liveFrameNoticeKey(login), "1");
  } catch {
    // 覚えられないだけで、次に見せるときにもう一度出る。
  }
}

export interface LiveFrameControlOptions {
  /** 切り替えを置く所 (帯の左)。 */
  readonly toolbar: HTMLElement;
  /** 案内の帯を置く所。 */
  readonly banner: HTMLElement;
  /** 案内を読んだかを覚える利用者。 */
  getLogin(): string;
  /** 作者が止めた / 戻した。 */
  onOffChange(off: boolean): void;
  /** 撮ってよいかが変わった (見せられて、止めておらず、案内を読む時間も取った)。 */
  onActiveChange(active: boolean): void;
}

export class LiveFrameControl {
  readonly #options: LiveFrameControlOptions;
  readonly #button: HTMLButtonElement;
  readonly #notice: HTMLElement;
  #shareable = false;
  #off = false;
  #active = false;
  /** 案内を閉じたか、出してから待ち終えた。 */
  #ready = false;
  #grace: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LiveFrameControlOptions) {
    this.#options = options;
    this.#button = makeToolbarButton({
      id: "live-frame-toggle",
      icon: "camera",
      label: LIVE_FRAME_STOP_LABEL,
      onClick: () => this.#choose(!this.#off),
    });
    this.#button.hidden = true;
    options.toolbar.appendChild(this.#button);

    this.#notice = document.createElement("div");
    this.#notice.className = "live-frame-notice";
    this.#notice.id = "live-frame-notice";
    this.#notice.setAttribute("role", "status");
    this.#notice.hidden = true;
    const message = document.createElement("p");
    message.textContent = LIVE_FRAME_NOTICE;
    this.#notice.appendChild(message);
    this.#notice.appendChild(
      this.#noticeButton(
        "live-frame-notice-ok",
        LIVE_FRAME_NOTICE_OK_LABEL,
        () => this.#closeNotice()
      )
    );
    this.#notice.appendChild(
      this.#noticeButton(
        "live-frame-notice-off",
        LIVE_FRAME_NOTICE_OFF_LABEL,
        () => {
          this.#closeNotice();
          this.#choose(true);
        }
      )
    );
    options.banner.appendChild(this.#notice);
  }

  /** 見せ方と、タブに覚えた「撮らない」を受け取る。変わるたびに呼ぶ。 */
  update(sharing: LiveFrameSharing, off: boolean): void {
    this.#shareable = canShareLiveFrame(sharing);
    this.#off = off;
    this.#render();
  }

  #choose(off: boolean): void {
    this.#off = off;
    // 先に撮るのをやめてから知らせる (止めた知らせの後に送らない)。
    this.#render();
    this.#options.onOffChange(off);
  }

  #render(): void {
    const { classList, dataset } = this.#button;
    this.#button.hidden = !this.#shareable;
    const on = !this.#off;
    dataset.state = on ? "on" : "off";
    classList.toggle("is-sharing", on);
    setToolbarButtonIcon(this.#button, on ? "camera" : "cameraOff");
    setToolbarButtonLabel(
      this.#button,
      on ? LIVE_FRAME_STOP_LABEL : LIVE_FRAME_RESUME_LABEL
    );

    const wanted = this.#shareable && on;
    if (wanted && !this.#ready) this.#announce();
    if (!wanted) this.#hideNotice();
    const active = wanted && this.#ready;
    if (active === this.#active) return;
    this.#active = active;
    this.#options.onActiveChange(active);
  }

  /** 初めてなら案内を出して待つ。読んだことのある人はそのまま始める。 */
  #announce(): void {
    if (readNoticed(this.#options.getLogin())) {
      this.#ready = true;
      return;
    }
    this.#notice.hidden = false;
    this.#grace ??= setTimeout(() => {
      this.#grace = null;
      this.#ready = true;
      this.#render();
    }, NOTICE_GRACE_MS);
  }

  /** 閉じた = 読んだ。 */
  #closeNotice(): void {
    writeNoticed(this.#options.getLogin());
    this.#hideNotice();
    this.#ready = true;
    this.#render();
  }

  #hideNotice(): void {
    this.#notice.hidden = true;
    if (this.#grace !== null) clearTimeout(this.#grace);
    this.#grace = null;
  }

  #noticeButton(
    id: string,
    label: string,
    onClick: () => void
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.id = id;
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }
}
