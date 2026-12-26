/**
 * サムネイルを上げる (Phase 4-4 / ADR 0019、登録式は ADR 0134)。
 *
 * 撮るのはエディタだけ。作品ページ (閲覧者側) は撮らない — 他人の実行結果が
 * 作者の作品の顔になる経路を作らないため。
 *
 * 上げる道は 2 つ。
 *
 * - **最初の 1 枚の自動** (`onSaved`)。作品にサムネイルがまだ無いときだけ、保存の着地で
 *   撮る (`?auto=1`)。既にあれば撮らない — 作者が選んだ 1 枚を保存のたびに上書きしない。
 *   失敗は黙って捨てる (撮れない作品は普通にあり、編集の邪魔になる知らせを出す価値が無い)。
 *   カメラを使った実行の画面は送らない (`autoThumbnailAllowed` — #1047)
 * - **作者の登録** (`register`)。撮影モードで撮った 1 枚で今の 1 枚を差し替える。作者が
 *   自分で押した操作なので、失敗は理由を返して知らせる
 *
 * 今の 1 枚の識別子 (`current`) は作品を開いたときの応答から受け取り、上げるたびに
 * 応答の値で進める。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { apiMessage, pageLocale } from "../ui/page-locale";
import {
  formatThumbnailLayout,
  MAX_THUMBNAIL_BYTES,
  THUMBNAIL_MIME,
  type CaptureMedia,
  type SketchFiles,
} from "@p5stage/shared";

import type { CapturedThumbnail } from "../preview-host";

const t = savingMessages(pageLocale());

export interface ThumbnailUploaderOptions {
  /**
   * 今出ている描画を撮る。撮れなければ null (`PreviewHost.capture`)。
   *
   * `files` はその保存が送った中身。最後に実行した中身と違えば撮らない (#334)。
   */
  capture(files: SketchFiles): Promise<CapturedThumbnail | null>;
  /** 差し替えられる送信関数 (テスト用)。既定は `fetch`。 */
  send?: typeof fetch;
}

/** 登録の結果。 */
export type ThumbnailUploadResult =
  | {
      readonly ok: true;
      readonly thumbnail: string;
      /** この送信で置けた (201)。false なら自動の前にできていた今の 1 枚 (`kept`)。 */
      readonly stored: boolean;
    }
  | { readonly ok: false; readonly message: string };

/** 送り先が断った理由を読む (`apiMessage`)。読めなければ既定の言葉。 */
export async function rejectionMessage(
  response: Response,
  fallback: string
): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  return apiMessage(body) ?? fallback;
}

/**
 * 撮れた画像・動画を、作者の操作なしに作品の顔として登録してよいか (#1047 / ADR 0134 の追記)。
 *
 * 公開作品の顔は一覧で誰にでも見えるので、カメラを使っていないと分かっているときだけ。映像を
 * 加工して出す作品も、映ったかどうかは見分けずに止める。マイクだけなら登録する (部屋の様子を
 * 残さない `stillAllowed` とは条件が違う)。
 */
export function autoThumbnailAllowed(
  media: readonly CaptureMedia[] | null | undefined
): boolean {
  return Array.isArray(media) && !media.includes("camera");
}

export class ThumbnailUploader {
  readonly #capture: ThumbnailUploaderOptions["capture"];
  readonly #send: typeof fetch;
  /** 今の 1 枚の識別子。無ければ null。 */
  #current: string | null = null;
  /** 自動の撮影から送信までが終わっていない。二重に走らせない。 */
  #busy = false;

  constructor(options: ThumbnailUploaderOptions) {
    this.#capture = options.capture;
    this.#send = options.send ?? ((...args) => fetch(...args));
  }

  /** 今の 1 枚の識別子 (`<revision>~<撮影の印>`、古い 1 枚は `<revision>`)。無ければ null。 */
  get current(): string | null {
    return this.#current;
  }

  /** 作品を開いた・切り替えた。その作品の今の 1 枚を受け取る。 */
  setCurrent(thumbnail: string | null): void {
    this.#current = thumbnail;
  }

  /**
   * 作品にサムネイルがまだ無ければ、その版のサムネイルを撮って上げる (最初の 1 枚の自動)。
   *
   * 呼ぶのは保存が着地した瞬間。`files` はその保存が送った中身 (`SaveState.savedFiles`)。
   * 画面に出ているのは最後に実行した中身で、**実行した後に書き換えて実行せずに
   * 保存すると、保存された中身とは違う** (#334)。その場合は撮影の処理が撮らずに null を
   * 返すので、ここでは撮れなかったときと同じく何もしない (次に実行 → 保存で撮れる)。
   * カメラを使った実行の画像も、送らずに捨てる (使わない版の保存か、作者の登録で付く)。
   *
   * この呼び出しで置けたなら true (別のタブで先に今の 1 枚ができていた — `kept` — なら
   * false)。動くサムネイルの自動 (`MotionUploader.onSaved`) はこれを見てから撮る — 自動で
   * 撮るのは最初の 1 枚の着地だけで、静止画が撮れない作品は動画も撮れない。
   */
  async onSaved(
    sketchId: string,
    revision: string,
    files: SketchFiles
  ): Promise<boolean> {
    if (this.#current !== null) return false;
    if (this.#busy) return false;
    this.#busy = true;
    try {
      const captured = await this.#capture(files);
      // 撮れなかった。次の保存でまた試す。
      if (captured === null) return false;
      if (!autoThumbnailAllowed(captured.media)) return false;
      const result = await this.#upload(sketchId, revision, captured, true);
      return result.ok && result.stored;
    } catch {
      // 回線が切れていても編集は続く。次の保存で撮り直せばよい。
      return false;
    } finally {
      this.#busy = false;
    }
  }

  /**
   * 撮影モードで撮った 1 枚を、その版のサムネイルとして登録する (今の 1 枚を差し替える)。
   * 断られた・届かなかったら理由を返す。
   */
  async register(
    sketchId: string,
    revision: string,
    captured: CapturedThumbnail
  ): Promise<ThumbnailUploadResult> {
    try {
      return await this.#upload(sketchId, revision, captured, false);
    } catch {
      return {
        ok: false,
        message: t.thumbnailOffline,
      };
    }
  }

  async #upload(
    sketchId: string,
    revision: string,
    captured: CapturedThumbnail,
    auto: boolean
  ): Promise<ThumbnailUploadResult> {
    const { image, layout } = captured;
    if (image.size === 0 || image.size > MAX_THUMBNAIL_BYTES) {
      return { ok: false, message: t.thumbnailTooLarge };
    }

    const query = new URLSearchParams({ rev: revision });
    if (auto) query.set("auto", "1");
    // 撮ったときの見え方 (ADR 0040)。測れなかったときは付けない — 画像だけでも
    // 受け取りは成り立つ (一覧のホバー再生がカードの大きさのまま動かすだけ)。
    if (layout !== null) query.set("layout", formatThumbnailLayout(layout));

    const response = await this.#send(
      `/api/sketches/${encodeURIComponent(sketchId)}/thumbnail?${query.toString()}`,
      {
        method: "POST",
        headers: { "Content-Type": THUMBNAIL_MIME },
        body: image,
      }
    );
    if (!response.ok) {
      return {
        ok: false,
        message: await rejectionMessage(response, t.thumbnailFailed),
      };
    }
    const body = (await response.json().catch(() => null)) as {
      thumbnail?: unknown;
    } | null;
    // 置けた 1 枚か、自動の 1 枚の前にできていた今の 1 枚 (`kept`)。
    if (typeof body?.thumbnail !== "string") {
      return { ok: false, message: t.thumbnailFailed };
    }
    this.#current = body.thumbnail;
    return {
      ok: true,
      thumbnail: body.thumbnail,
      stored: response.status === 201,
    };
  }
}
