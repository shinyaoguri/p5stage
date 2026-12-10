/**
 * 作品を Gist へ保存する側の段取り (Phase 2-3)。
 *
 * GitHub を叩くのはサーバ (ADR 0010)。ここが相手にするのは自分のオリジンの API だけで、
 * 持つのは「今どういう状態か」と「いつ送るか」。
 *
 * 保存の起点は 2 つある。
 *
 * - **明示の保存** (`saveNow`) … 初回はここでしか通らない。まだ Gist が無い作品を
 *   自動保存で勝手に作らない。利用者の GitHub に物を作る操作なので、最初の 1 回は
 *   必ず本人の意思で行う
 * - **自動保存** (`scheduleSave`) … 実行のたびに間引いて PATCH する (要件 3.2)。
 *   打鍵ごとではなく実行ごとにするのは、リビジョンが「動かした形」の履歴になるため
 */

import type { SketchFiles } from "@p5stage/shared";

import type { ListingHold } from "../../lib/sketches/fingerprint";
import { isLicense, type License } from "../../lib/sketches/license";
import { isVisibility, type Visibility } from "../../lib/sketches/sketch";
import { readFailureResponse } from "../legal/terms-required";
import { readListingHold } from "./visibility-change";

/** 実行が続いている間、保存を待たせる時間。 */
const AUTO_SAVE_DELAY_MS = 1500;

export type SaveStatus =
  /** 一度も保存していない (Gist がまだ無い)。 */
  | "unsaved"
  /** 保存済みだが、その後に変更がある。 */
  | "dirty"
  | "saving"
  | "saved"
  | "error"
  /**
   * GitHub 上で Gist が消え、作品が凍結された (ADR 0026)。**もう保存しない**。
   *
   * 手元の変更は下書きに残り、新しいスケッチとして持ち出すことだけができる
   * (`detach` してから `saveNow`)。
   */
  | "frozen";

export interface SavedGist {
  readonly id: string;
  readonly url: string;
  readonly revision: string;
}

export interface SaveState {
  readonly status: SaveStatus;
  /** 作品 ID。器を作った時点で決まる。 */
  readonly sketchId: string | null;
  readonly gist: SavedGist | null;
  /** 最後に保存できた時刻。 */
  readonly savedAt: number | null;
  /** 失敗の理由 (status が error のときだけ)。 */
  readonly message: string | null;
  /**
   * 最後に保存できたときに**その保存が送った中身** (#334)。保存で送っていない
   * (開いただけ・切り離した・凍結した) なら null。
   *
   * 着地でサムネイルを撮るかの判定に使う — 撮れるのは最後に実行した中身の描画なので、
   * これと違えばその版の顔にならない。通信の間に書き換えた分 (`hasUnsentChanges`) は
   * 含まない。比べる相手は画面の今の中身ではなく、この版に入った中身。
   */
  readonly savedFiles: SketchFiles | null;
}

/**
 * 初回保存で決める値。公開範囲は後から作品メニューでも変えられる (#165)。
 * ライセンスも後から作品の情報で変えられる (#289)。
 */
export interface SketchMeta {
  readonly title: string;
  readonly visibility: "public" | "unlisted";
  /**
   * 外向きのライセンス (ADR 0044 の決定 2)。設定の既定 (`defaultLicense`) を渡す。
   *
   * 省けるようにはしない。サーバは送られなければ CC BY-SA 4.0 を入れるので、渡し忘れた
   * 呼び出し箇所があっても保存は通り、**設定を MIT にした人の作品が黙って CC BY-SA に
   * なる**。型で全部の呼び出し箇所に渡させる。
   */
  readonly license: License;
}

/** サーバが作った作品の値 (POST の応答)。 */
export interface CreatedSketch {
  /** 作られたライセンス。応答から読めなければ null。 */
  readonly license: License | null;
  /**
   * 作られた公開範囲 (#302)。応答から読めなければ送った値、それも無ければ null。
   * 送った後で設定を変えられても、作られた値を言うために応答を先に見る。
   */
  readonly visibility: Visibility | null;
}

export interface SketchSaverOptions {
  /** 保存する内容を取りに行く。予約が確定した時点の中身を送るため関数で持つ。 */
  getFiles(): SketchFiles;
  /** 状態が変わった。表示はこれを受けて描く。 */
  onState(state: SaveState): void;
  /** 既に開いている作品の ID (URL の `?sketch=`)。 */
  sketchId?: string | null;
  /**
   * 器ができた。URL に載せ直すために使う。
   *
   * `created` はサーバが作った値 (#289)。送った値ではなくこちらを見せる — 送り損ねた
   * ・サーバが補った値を、送ったつもりの値として言わないため。
   */
  onCreated?(sketchId: string, created: CreatedSketch): void;
  /** 保存しようとして、作品が凍結されていると分かった (ADR 0026)。 */
  onFrozen?(): void;
  /**
   * 保存が着地した後の、一覧に載せない理由 (#551 / ADR 0084)。判定は版が進むときに
   * サーバが書き直すので、保存のたびに応答から受け取る。応答から読めなければ呼ばない。
   */
  onListingHold?(hold: ListingHold | null): void;
  /**
   * 保存しようとして、利用規約への同意が要ると断られた (#290)。`version` は同意を
   * 求めている規約の版。
   *
   * 呼ぶ前に状態は `error` (理由は「利用規約への同意が必要です」) にしてある。同意して
   * もらえたら、呼び出し側が `saveNow` でやり直す。それまで自動保存は止める (実行の
   * たびに断られに行かない)。
   */
  onTermsRequired?(version: string): void;
}

/** 同意が要ると断られたが、応答に文言が無いときの理由。 */
export const TERMS_REQUIRED_MESSAGE = "利用規約への同意が必要です";

export class SketchSaver {
  readonly #getFiles: SketchSaverOptions["getFiles"];
  readonly #onState: SketchSaverOptions["onState"];
  readonly #onCreated: SketchSaverOptions["onCreated"];
  readonly #onFrozen: SketchSaverOptions["onFrozen"];
  readonly #onListingHold: SketchSaverOptions["onListingHold"];
  readonly #onTermsRequired: SketchSaverOptions["onTermsRequired"];

  #sketchId: string | null;
  #gist: SavedGist | null = null;
  #status: SaveStatus = "unsaved";
  #savedAt: number | null = null;
  #message: string | null = null;
  /** 最後に保存できたときに送った中身 (#334)。`SaveState.savedFiles`。 */
  #savedFiles: SketchFiles | null = null;
  #dirty = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #inFlight: Promise<void> | null = null;
  /** 保存中に変更が来た。着地したらもう一度送る。 */
  #again = false;
  /**
   * 「今どの作品を編集しているか」の世代。開き直し・別の作品への切り替え・凍結で進む。
   *
   * 飛んでいる保存の応答が、その間に切り替わった別の作品の状態を上書きしないため。
   */
  #generation = 0;
  /**
   * 利用規約への同意が要ると断られ、まだ明示の保存で試し直していない (#290)。
   *
   * 立っている間は自動保存を送らない。同意するまで何度送っても断られるだけで、
   * 実行のたびに同意のダイアログが出直すことになる。下ろすのは `saveNow` だけ。
   */
  #termsBlocked = false;

  constructor(options: SketchSaverOptions) {
    this.#getFiles = options.getFiles;
    this.#onState = options.onState;
    this.#onCreated = options.onCreated;
    this.#onFrozen = options.onFrozen;
    this.#onListingHold = options.onListingHold;
    this.#onTermsRequired = options.onTermsRequired;
    this.#sketchId = options.sketchId ?? null;
  }

  get state(): SaveState {
    return {
      status: this.#status,
      sketchId: this.#sketchId,
      gist: this.#gist,
      savedAt: this.#savedAt,
      message: this.#message,
      savedFiles: this.#savedFiles,
    };
  }

  /** 保存済みの作品を開いたことを伝える (再開時)。 */
  adopt(sketchId: string, gist: SavedGist | null): void {
    this.#generation += 1;
    this.#sketchId = sketchId;
    this.#gist = gist;
    // 開いた中身は送っていない。前の作品で送った中身と比べさせない (#334)。
    this.#savedFiles = null;
    this.#dirty = false;
    this.#emit(gist === null ? "unsaved" : "saved");
  }

  /**
   * 今の作品から切り離す (新規に始めるとき)。凍結もここで解ける。
   *
   * 予約中の自動保存も捨てる。これをやらないと、新しく書き始めた内容が**前の作品の
   * Gist へ**書き込まれる。
   */
  detach(): void {
    this.#clearTimer();
    this.#generation += 1;
    this.#sketchId = null;
    this.#gist = null;
    this.#savedAt = null;
    this.#savedFiles = null;
    this.#dirty = false;
    this.#again = false;
    this.#emit("unsaved");
  }

  /**
   * 作品が凍結された (ADR 0026)。以後は自動保存も明示の保存も送らない。
   *
   * 予約中の自動保存を捨て、飛んでいる保存の応答も世代で無効にする — 凍結の後に
   * 着地した保存が「保存しました」と出すと、編集できない作品に書けたように見える。
   * 抜け出すのは `detach` (新しいスケッチとして始める) だけ。
   */
  freeze(): void {
    this.#clearTimer();
    this.#generation += 1;
    this.#gist = null;
    this.#savedFiles = null;
    this.#again = false;
    this.#emit("frozen");
  }

  get frozen(): boolean {
    return this.#status === "frozen";
  }

  /**
   * 送っていない変更があるか。
   *
   * 状態が `saved` でも真のことがある — 保存の通信の間に書き替えた分は、着地の
   * 後にもう一度送られる (`#again`)。下書きを消してよいのは、これが偽のとき
   * だけ (#168)。
   */
  get hasUnsentChanges(): boolean {
    return this.#dirty;
  }

  /** 内容が変わった。ここでは送らない (送るのは実行か明示の保存)。 */
  markDirty(): void {
    this.#dirty = true;
    // 凍結中はフラグだけ持つ。表示は凍結のまま (どこにも保存しないので「未保存」と
    // 言い直す意味が無い)。
    if (this.#status === "frozen") return;

    if (this.#status === "saving") {
      this.#again = true;
      return;
    }
    // 失敗の理由は次の保存まで出したままにする。打鍵で消えると、何が起きて
    // 保存できていないのか分からないまま書き続けることになる。
    if (this.#status === "error") return;

    const next = this.#gist === null ? "unsaved" : "dirty";
    if (this.#status !== next) this.#emit(next);
  }

  /**
   * 実行のたびに呼ぶ。Gist ができている作品だけ、間引いて自動保存する。
   *
   * 変更が無ければ何もしない。同じ内容でリビジョンを増やしても履歴が読みにくく
   * なるだけで、GitHub のレート制限を削る意味しか無い。
   */
  scheduleSave(): void {
    if (this.#status === "frozen") return;
    if (this.#termsBlocked) return;
    if (this.#gist === null || !this.#dirty) return;

    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#save(null);
    }, AUTO_SAVE_DELAY_MS);
  }

  /**
   * 今すぐ保存する。初回は `meta` (タイトルと公開範囲) が要る。
   *
   * 失敗しても投げない。保存できないことは分岐の一つで、編集を止める理由にはならない。
   */
  saveNow(meta: SketchMeta | null = null): Promise<void> {
    this.#clearTimer();
    if (this.#status === "frozen") return Promise.resolve();
    // 明示の保存は、同意が要ると断られた後でも送る (同意した後のやり直しもここを通る)。
    this.#termsBlocked = false;
    // 変わっていないなら送らない。同じ内容のリビジョンは履歴を読みにくくする。
    if (!this.#dirty && this.#gist !== null) return Promise.resolve();
    return this.#save(meta);
  }

  /** 予約中の自動保存を捨てる。ページを離れるときなど。 */
  cancelScheduled(): void {
    this.#clearTimer();
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  async #save(meta: SketchMeta | null): Promise<void> {
    // 走っている保存があれば、その着地を待ってからもう一度送る。同時に 2 本
    // 走らせると、遅い方の古い内容が新しいリビジョンとして残りうる。
    if (this.#inFlight !== null) {
      this.#again = true;
      return this.#inFlight;
    }

    const run = this.#perform(meta).finally(() => {
      this.#inFlight = null;
    });
    this.#inFlight = run;
    await run;

    if (
      this.#again &&
      this.#dirty &&
      this.#status !== "error" &&
      this.#status !== "frozen"
    ) {
      this.#again = false;
      await this.#save(null);
      return;
    }
    this.#again = false;
  }

  async #perform(meta: SketchMeta | null): Promise<void> {
    const generation = this.#generation;
    this.#emit("saving");
    // 送ると決めた時点の中身を採る。通信の間に変わった分は #again で送り直す。
    const files = this.#getFiles();
    this.#dirty = false;

    try {
      let sketchId = this.#sketchId;
      if (sketchId === null) {
        const created = await this.#createSketch(meta);
        if (created === null) return;
        if (generation !== this.#generation) return;
        sketchId = created.id;
        this.#sketchId = sketchId;
        this.#onCreated?.(sketchId, {
          license: created.license,
          visibility: created.visibility,
        });
      }

      const response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/files`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ files }),
        }
      );

      // 通信の間に別の作品へ切り替わっていたら、この結果は今の状態ではない。
      if (generation !== this.#generation) return;

      if (!response.ok) {
        const failure = await describeFailure(response);
        if (generation !== this.#generation) return;
        if (failure.code === "gist_deleted") {
          // 送れなかった中身は手元 (と下書き) にしか無い。フラグを戻してから凍る。
          this.#dirty = true;
          this.freeze();
          this.#onFrozen?.();
          return;
        }
        if (failure.termsVersion !== null) {
          this.#requireTerms(failure.message, failure.termsVersion);
          return;
        }
        this.#fail(failure.message);
        return;
      }

      const body = (await response.json()) as {
        gist?: SavedGist;
        sketch?: unknown;
      };
      this.#gist = body.gist ?? this.#gist;
      if (typeof body.sketch === "object" && body.sketch !== null) {
        this.#onListingHold?.(readListingHold(body.sketch));
      }
      this.#savedAt = Date.now();
      // 着地に渡すのは、送ると決めた時点で採った中身 (#334)。
      this.#savedFiles = files;
      this.#message = null;
      this.#emit("saved");
    } catch {
      if (generation !== this.#generation) return;
      this.#fail("保存できませんでした。接続を確認してください");
    }
  }

  /** 器を作る。失敗したら null を返し、状態には理由を残す。 */
  async #createSketch(
    meta: SketchMeta | null
  ): Promise<(CreatedSketch & { readonly id: string }) | null> {
    const response = await fetch("/api/sketches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(meta ?? {}),
    });

    if (!response.ok) {
      const failure = await describeFailure(response);
      if (failure.termsVersion !== null) {
        this.#requireTerms(failure.message, failure.termsVersion);
      } else {
        this.#fail(failure.message);
      }
      return null;
    }

    const body = (await response.json()) as {
      sketch?: { id?: string; license?: unknown; visibility?: unknown };
    };
    const id = body.sketch?.id;
    if (typeof id !== "string") {
      this.#fail("保存できませんでした (応答を解釈できません)");
      return null;
    }
    const license = body.sketch?.license;
    const visibility = body.sketch?.visibility;
    return {
      id,
      license: isLicense(license) ? license : null,
      visibility: isVisibility(visibility)
        ? visibility
        : (meta?.visibility ?? null),
    };
  }

  /**
   * 利用規約への同意が要ると断られた (#290)。失敗として理由を出し、自動保存を止めてから
   * 呼び出し側に知らせる (同意のダイアログを出すのはあちら)。
   */
  #requireTerms(message: string, version: string): void {
    this.#termsBlocked = true;
    this.#fail(message);
    this.#onTermsRequired?.(version);
  }

  #fail(message: string): void {
    // 送れなかった内容はまだ手元にしか無い。次の保存で送り直せるようフラグを戻す。
    this.#dirty = true;
    this.#message = message;
    this.#emit("error");
  }

  #emit(status: SaveStatus): void {
    this.#status = status;
    if (status !== "error") this.#message = null;
    this.#onState(this.state);
  }
}

/**
 * 失敗の応答を、その人が次に何をすればいいか分かる文言にする。
 *
 * 種類 (`code`) も返す。凍結 (`gist_deleted`) と規約への同意 (`terms_required` —
 * `termsVersion`) は文言を出すだけでは済まず、保存の状態そのものが変わるため。
 */
async function describeFailure(response: Response): Promise<{
  readonly code: string | null;
  readonly message: string;
  readonly termsVersion: string | null;
}> {
  const { code, message, termsVersion } = await readFailureResponse(response);
  if (message !== null) return { code, message, termsVersion };
  if (termsVersion !== null) {
    return { code, message: TERMS_REQUIRED_MESSAGE, termsVersion };
  }
  if (response.status === 401) {
    return {
      code,
      message: "ログインが切れました。ログインし直してください",
      termsVersion,
    };
  }
  return {
    code,
    message: `保存できませんでした (${response.status})`,
    termsVersion,
  };
}
