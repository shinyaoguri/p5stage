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
 *   打鍵ごとではなく実行ごとにするのは、リビジョンが「動かした形」の履歴になるため。
 *   送るのは**実行した中身** (#665)。間引きの待ちの間に打った分は、まだ動かしていない
 *   ので送らない (ライブの観覧者が、作者の画面で動いていないコードを受け取らないため)
 *
 * GitHub のレート制限で断られたら、明けるまで**どちらも送らない** (#705)。制限中に
 * 送り続けると、その人だけでなく連携 (OAuth App) ごと締め出されうる。p5stage の
 * 利用者ごとの保存の上限 (1 時間に 360 回 — #960) で断られたときも同じように待つ。
 *
 * Gist へ後から送る作品 (#1014) では、保存は p5stage が受け取った時点で答え、Gist へは
 * 作者ごとの送り手が後から送る。応答に載る同期の様子 (`SaveState.sync` — #1041) を持ち、
 * 未同期の版が残る間は届いたかを間を空けて確かめ直す (`save-sync.ts`)。
 */

import type { SketchFiles } from "@p5stage/shared";

import { sameSketchFiles } from "./same-files";
import {
  nextSyncCheckDelay,
  readSyncView,
  SYNC_CHECK_FIRST_MS,
  watchesSync,
  type SaveSync,
  type SyncView,
} from "./save-sync";

import type { ListingHold } from "../../lib/sketches/fingerprint";
import { isVisibility, type Visibility } from "../../lib/sketches/sketch";
import { readApiFailure } from "../legal/terms-required";
import { formatSavedAt } from "../ui/format-saved-at";
import { readListingHold } from "./visibility-change";

/** 実行が続いている間、保存を待たせる時間。 */
const AUTO_SAVE_DELAY_MS = 1500;

/**
 * 実行した中身に構文エラーがあるかの答えを待つ上限 (#959)。過ぎたら、今までどおり
 * 保存する側に倒す。言語サービスが答えないせいで自動保存が止まり続けるよりよい。
 */
const SYNTAX_CHECK_TIMEOUT_MS = 5000;

/** レート制限で断られ、待つ秒数を読めなかったときに待つ秒数 (#705)。 */
const RATE_LIMIT_DEFAULT_SECONDS = 60;

/** 続けて断られて待ちを延ばすときの上限の秒数 (#705)。 */
const RATE_LIMIT_MAX_BACKOFF_SECONDS = 60 * 60;

/**
 * 利用者ごとの保存の上限に達したときの知らせ (#960)。数はサーバーの `GIST_SAVE_LIMIT`
 * (`lib/sketches/save-quota.ts`) と揃える。
 */
const QUOTA_LIMITED_MESSAGE =
  "保存の回数が 1 時間あたりの上限 (360 回) に達しました";

const MINUTE_MS = 60_000;

/**
 * 保存を待たせる制限の種類。
 *
 * - `github` … GitHub のレート制限で断られた (#705)。空く時刻は GitHub の言う目安で、
 *   待ったのにまた断られたら待ちを延ばす
 * - `quota` … p5stage の、利用者ごとの保存の上限 (1 時間に 360 回 — #960 / ADR 0148) に
 *   達した。空く時刻はサーバーが数えて分かっているので、延ばさない
 */
type SaveLimit = "github" | "quota";

/** 断られた応答の種類から、待たせる制限の種類を引く。待たせない失敗は null。 */
function saveLimitOf(code: string | null): SaveLimit | null {
  if (code === "github_rate_limit") return "github";
  if (code === "save_rate_limit") return "quota";
  return null;
}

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

/**
 * 最後の実行を自動保存から外した理由 (#959)。外していなければ null。
 *
 * - `syntax-error` … 実行した中身に構文エラーがあった (エディタの赤線と同じ診断)
 */
export type SkippedRun = "syntax-error";

export interface SavedGist {
  readonly id: string;
  readonly url: string;
  readonly revision: string;
  /**
   * その版が Gist でできた時刻 (ミリ秒)。分からなければ無い・null。
   *
   * 着いた版が今の編集元より古い世代かを、これで比べる (#778。`newerGist`)。
   */
  readonly committedAt?: number | null;
}

/**
 * 着いた版 (`next`) を編集元にするか。今の版 (`current`) より古い世代と分かるときだけ退ける。
 *
 * #778 では、保存の応答が同じタブの名前の書き戻しで進めた版より古いことに備えた。
 * 名前の書き戻しは編集元を進めなくなったので (#777)、今その行き違いは起きない。
 * 編集元が保存の通信中に別の経路で進んだときに古い応答で戻さないための守りとして残す。
 * 世代が分からないときは今までどおり着いた方を採る。
 */
export function newerGist(
  current: SavedGist | null,
  next: SavedGist
): SavedGist {
  if (current === null || current.id !== next.id) return next;
  const before = current.committedAt ?? null;
  const after = next.committedAt ?? null;
  if (before !== null && after !== null && after < before) return current;
  return next;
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
  /**
   * 最後の実行を自動保存から外した理由 (#959)。外していなければ null。
   *
   * status とは別の軸。外した実行は送らないので、status は今までどおり未保存の変更が
   * あること (`dirty`) や、その前の実行の保存の行方 (`saving` / `saved`) を言う。
   * 下ろすのは次の実行 (`scheduleSave`) と明示の保存、作品の切り替え。
   */
  readonly skippedRun: SkippedRun | null;
  /**
   * Gist へ後から送る作品の同期の様子 (#1041)。未同期の版の数・止めた理由・トークンを
   * 断られて送れずにいるか・手動保存の版が届いたか。PATCH の経路 (保存が Gist に書いてから
   * 答える)・まだ Gist が無い・分からないときは null。
   *
   * status とは別の軸。保存は p5stage が受け取った時点で `saved` になり、これは Gist へ
   * 届いたかを言う。
   */
  readonly sync: SaveSync | null;
}

/**
 * 初回保存で決める値。公開範囲は後から「共有」でも変えられる (#165)。
 * ライセンスは送らない — すべての作品が CC BY 4.0 (ADR 0098)。
 */
export interface SketchMeta {
  readonly title: string;
  readonly visibility: "public" | "unlisted";
}

/** サーバが作った作品の値 (POST の応答)。 */
export interface CreatedSketch {
  /**
   * 作られた公開範囲 (#302)。応答から読めなければ送った値、それも無ければ null。
   * 送った後で設定を変えられても、作られた値を言うために応答を先に見る。
   */
  readonly visibility: Visibility | null;
  /**
   * 作られた名前 (#780)。応答から読めなければ送った値、それも無ければ null。
   * エディタはこれを「正本に載っている名前」として覚え、作っている間に付け替えた
   * 名前だけを改めて送る。
   */
  readonly title: string | null;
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
  /**
   * 保存しようとして、編集元の版が今の版と違うと断られた (#664)。`currentRevision` は
   * 今の版。
   *
   * 別のタブや GitHub で先に保存されている。手元の変更は未送信のまま残し、状態は
   * `error` にしてある。最新の版と合わせて `rebase` するまで自動保存は止める (同じ版を
   * 何度送っても断られる)。
   */
  onConflict?(currentRevision: string): void;
}

/**
 * 2xx の応答から保存できた版を読めなかったときの理由 (#833)。本番の更新で画面が古くなった
 * ときに起きうるので、読み直しを勧める。
 */
export const UNCONFIRMED_SAVE_MESSAGE =
  "保存できたか確かめられませんでした。ページを読み込み直してください (編集は下書きに残っています)";

/** 同意が要ると断られたが、応答に文言が無いときの理由。 */
export const TERMS_REQUIRED_MESSAGE = "利用規約への同意が必要です";

export class SketchSaver {
  readonly #getFiles: SketchSaverOptions["getFiles"];
  readonly #onState: SketchSaverOptions["onState"];
  readonly #onCreated: SketchSaverOptions["onCreated"];
  readonly #onFrozen: SketchSaverOptions["onFrozen"];
  readonly #onListingHold: SketchSaverOptions["onListingHold"];
  readonly #onTermsRequired: SketchSaverOptions["onTermsRequired"];
  readonly #onConflict: SketchSaverOptions["onConflict"];

  #sketchId: string | null;
  #gist: SavedGist | null = null;
  #status: SaveStatus = "unsaved";
  #savedAt: number | null = null;
  #message: string | null = null;
  /** 最後に保存できたときに送った中身 (#334)。`SaveState.savedFiles`。 */
  #savedFiles: SketchFiles | null = null;
  /** 最後の実行を自動保存から外した理由 (#959)。`SaveState.skippedRun`。 */
  #skippedRun: SkippedRun | null = null;
  /** 同期の様子 (#1041)。`SaveState.sync`。 */
  #sync: SaveSync | null = null;
  /**
   * 届いたかを確かめる手動保存の版 (#1041)。最後の保存が手動保存で、Gist へ後から送る作品の
   * ときだけ立つ。
   */
  #confirmRevision: string | null = null;
  /** 届いたかを確かめ直すタイマー (#1041)。 */
  #syncTimer: ReturnType<typeof setTimeout> | null = null;
  /** 次に確かめ直すまでの間隔。 */
  #syncDelay = SYNC_CHECK_FIRST_MS;
  /**
   * 同期の様子を書き直した世代 (#1041)。保存の応答と開き直しで進む。確かめ直しの答えは、
   * 引いている間に進んでいたら捨てる (後から書いた方が新しい)。
   */
  #syncEpoch = 0;
  /**
   * 構文の答えを待っている実行を、実行した順に当てるための列 (#959。`scheduleCheckedSave`)。
   */
  #checkedRuns: Promise<void> = Promise.resolve();
  /**
   * 答えを待っている実行がまだ有効かの世代 (#959)。明示の保存と作品の切り替えで進む。
   * 進んだ後に着いた答えは捨てる — 明示の保存がその時点の中身を送り、別の作品へ
   * 切り替えたなら前の作品の実行は送り先が無い。
   */
  #runToken = 0;
  /**
   * 編集元の版 (`#gist.revision`) の中身 (#664)。開いた中身か、最後に保存が送った中身。
   * 競合したときに、最新の版と手元を突き合わせる基準になる。分からなければ null。
   */
  #baseFiles: SketchFiles | null = null;
  /**
   * 編集元の版が今の版と違うと断られ、まだ最新の版に合わせていない (#664)。
   * 立っている間は自動保存を送らない。下ろすのは `rebase` だけ。
   */
  #conflicted = false;
  #dirty = false;
  /**
   * 画面の中身が、開いたときに下書きから戻したままか (#1057)。立っている間の実行は
   * 自動保存に回さない。下ろすのは編集 (`markDirty`)・明示の保存・作品の切り替え。
   */
  #restoredOnly = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #inFlight: Promise<void> | null = null;
  /**
   * まだ送っていない、最後に実行した中身 (#665)。自動保存はこれを送る。
   * 明示の保存 (その時点の編集内容を送る) に吸われたら捨てる。
   */
  #pendingRun: SketchFiles | null = null;
  /** 保存中に明示の保存が押された。着地したらその時点の中身をもう一度送る。 */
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
  /**
   * GitHub のレート制限 (#705) か保存の上限 (#960) が明ける時刻。制限されていなければ null。
   *
   * どちらも作品ではなく利用者に掛かるので、別の作品へ切り替えても下ろさない。
   */
  #limitedUntil: number | null = null;
  /** 待っている制限の種類。知らせる文言を分ける。 */
  #limitKind: SaveLimit = "github";
  /** 明けたら送り直すためのタイマー。間引きの予約 (`#timer`) とは別に持つ。 */
  #limitTimer: ReturnType<typeof setTimeout> | null = null;
  /** レート制限で続けて断られた回数。保存が通ったら 0 に戻す。 */
  #limitStreak = 0;

  constructor(options: SketchSaverOptions) {
    this.#getFiles = options.getFiles;
    this.#onState = options.onState;
    this.#onCreated = options.onCreated;
    this.#onFrozen = options.onFrozen;
    this.#onListingHold = options.onListingHold;
    this.#onTermsRequired = options.onTermsRequired;
    this.#onConflict = options.onConflict;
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
      skippedRun: this.#skippedRun,
      sync: this.#sync,
    };
  }

  /**
   * 保存済みの作品を開いたことを伝える (再開時)。
   *
   * `files` は開いた版 (`gist.revision`) の中身 (#664)。下書きから始めたときも、
   * 下書きの中身ではなく作品の版の中身を渡す。分からなければ省く。`sync` は開いた時点の
   * 同期の様子 (#1041)。Gist へ後から送る作品でなければ省く。
   */
  adopt(
    sketchId: string,
    gist: SavedGist | null,
    files: SketchFiles | null = null,
    sync: SyncView | null = null
  ): void {
    this.#generation += 1;
    this.#sketchId = sketchId;
    this.#restoredOnly = false;
    this.#gist = gist;
    this.#baseFiles = gist === null ? null : files;
    this.#runToken += 1;
    this.#conflicted = false;
    this.#pendingRun = null;
    // 開いた中身は送っていない。前の作品で送った中身と比べさせない (#334)。
    this.#savedFiles = null;
    this.#skippedRun = null;
    this.#dirty = false;
    // 開いただけでは確かめる手動保存の版は無い。
    this.#setSync(gist === null ? null : sync, null);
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
    this.#restoredOnly = false;
    this.#runToken += 1;
    this.#gist = null;
    this.#savedAt = null;
    this.#savedFiles = null;
    this.#baseFiles = null;
    this.#conflicted = false;
    this.#pendingRun = null;
    this.#skippedRun = null;
    this.#setSync(null, null);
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
    this.#runToken += 1;
    this.#savedFiles = null;
    this.#baseFiles = null;
    this.#conflicted = false;
    this.#pendingRun = null;
    this.#skippedRun = null;
    // 凍結した作品にはもう送らない。止めた理由 (`gone`) を重ねて言わない。
    this.#setSync(null, null);
    this.#again = false;
    this.#emit("frozen");
  }

  get frozen(): boolean {
    return this.#status === "frozen";
  }

  /** 編集元の版の中身 (#664)。分からなければ null。 */
  get baseFiles(): SketchFiles | null {
    return this.#baseFiles;
  }

  /** 版の食い違いで断られ、まだ最新の版に合わせていないか (#664)。 */
  get conflicted(): boolean {
    return this.#conflicted;
  }

  /**
   * 最新の版に合わせた (#664)。呼び出し側が最新の版 (`revision` / `files`) と手元を
   * 混ぜてエディタへ戻した後に呼ぶ。以後はその版を編集元として送る。
   *
   * 混ぜた中身はまだ送っていないので未送信のまま。自動保存も戻る。合わせるものが
   * 無かった (最新の版の中身が編集元と同じ) なら、`keepPendingRun` で断られた実行の
   * 中身を残し、`resend` でそれを送る。
   */
  rebase(revision: string, files: SketchFiles, keepPendingRun = false): void {
    if (this.#gist === null || this.#status === "frozen") return;
    this.#gist = { ...this.#gist, revision };
    this.#baseFiles = files;
    this.#conflicted = false;
    // 断られた実行の中身は、合わせる前の中身。合わせた後の中身は次の実行で送る。
    if (!keepPendingRun) this.#pendingRun = null;
    this.#dirty = true;
    this.#emit("dirty");
  }

  /**
   * 断られた保存を送り直す (#664 で、合わせるものが無かったとき)。断られたのが
   * 自動保存なら、そのとき実行した中身を送る (#665 — 後から打った分を混ぜない)。
   * 明示の保存だったなら、今の編集内容を送る。
   */
  resend(): Promise<void> {
    if (this.#status === "frozen" || this.#conflicted) return Promise.resolve();
    if (this.#pendingRun === null) return this.saveNow();
    this.#clearTimer();
    return this.#save("run", null);
  }

  /**
   * 送っていない変更があるか。
   *
   * 状態が `saved` でも真のことがある — 自動保存が送るのは実行した中身で、実行の
   * 後や保存の通信の間に書き替えた分は送っていない (#665)。下書きを消してよいのは、
   * これが偽のときだけ (#168)。
   */
  get hasUnsentChanges(): boolean {
    return this.#dirty;
  }

  /**
   * 走っている保存が (続けて送る分も含めて) 着地するまで待つ (#854 — 更新の札で読み直す前)。
   * 失敗しても投げない。予約中の自動保存 (間引きの待ち) とレート制限の待ちは待たない —
   * どちらも送っていない変更として残り、`hasUnsentChanges` が言う。
   */
  async settled(): Promise<void> {
    while (this.#inFlight !== null) {
      await this.#inFlight.catch(() => undefined);
      // 着地の直後に続きの保存 (保存中に押された明示の保存など) が始まっていれば、それも待つ。
      await Promise.resolve();
    }
  }

  /**
   * 開いた作品を、手元の下書きから始めた (#1057 / ADR 0113 の追記)。`adopt` の後に呼ぶ。
   *
   * 未送信の変更として扱うが、**本人が編集するまで実行しても自動保存しない**。下書きは
   * 同じブラウザのタブの間で共有なので、別のタブの書きかけのことがある。開いただけで
   * Gist へ送らない。明示の保存は編集の前でも送る。
   */
  markRestored(): void {
    this.markDirty();
    this.#restoredOnly = true;
  }

  /** 内容が変わった。ここでは送らない (送るのは実行か明示の保存)。 */
  markDirty(): void {
    this.#dirty = true;
    this.#restoredOnly = false;
    // 凍結中はフラグだけ持つ。表示は凍結のまま (どこにも保存しないので「未保存」と
    // 言い直す意味が無い)。
    if (this.#status === "frozen") return;

    // 保存の通信の間に打った分は、着地の後に勝手には送らない。送るのは次の実行か
    // 明示の保存 (#665 — まだ動かしていない中身を履歴とライブに載せない)。
    if (this.#status === "saving") return;
    // 失敗の理由は次の保存まで出したままにする。打鍵で消えると、何が起きて
    // 保存できていないのか分からないまま書き続けることになる。
    if (this.#status === "error") return;

    const next = this.#gist === null ? "unsaved" : "dirty";
    if (this.#status !== next) this.#emit(next);
  }

  /**
   * 実行のたびに、**実行した中身** (`files`) を渡して呼ぶ (#665)。Gist ができている
   * 作品だけ、間引いて自動保存する。続けて実行したら最後の実行の中身を送る。
   *
   * 変更が無ければ何もしない。同じ内容でリビジョンを増やしても履歴が読みにくく
   * なるだけで、GitHub のレート制限を削る意味しか無い。下書きから戻したままの中身も
   * 送らない (#1057。`markRestored`)。
   */
  scheduleSave(files: SketchFiles): void {
    if (this.#status === "frozen" || this.#restoredOnly) return;
    // 外した実行より新しい実行が来た。外したことはもう最後の実行の話ではない (#959)。
    this.#clearSkippedRun();
    if (this.#termsBlocked || this.#conflicted) return;
    if (this.#gist === null) return;
    if (this.#inFlight === null && this.#unchanged(files)) {
      // 保存済みの版と同じ中身を動かした (打って戻した)。予約していた前の実行も、
      // もう最後の実行ではないので送らない。
      this.#pendingRun = null;
      this.#clearTimer();
      return;
    }

    this.#pendingRun = files;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#save("run", null);
    }, AUTO_SAVE_DELAY_MS);
  }

  /**
   * 実行のたびに、実行した中身と、それを自動保存から外す理由の答え (`verdict`) を渡して
   * 呼ぶ (#959)。答えが null なら `scheduleSave`、理由があれば `skipRun` に回す。
   *
   * 答え (言語サービスへの問い合わせ) は非同期なので、2 つの行き違いをここで防ぐ。
   *
   * - **答えは実行した順に当てる**。続けて実行したとき、前の動く版の答えを後の
   *   構文エラーの答えが追い越すと、前の版を予約しないまま外すことになる
   * - **答えを待つ間に明示の保存か作品の切り替えがあれば、その答えは捨てる**。
   *   明示の保存はその時点の中身を送るので、着いてから前の実行を予約し直すと、保存の後に
   *   古い実行の中身を送って上書きしうる
   *
   * 答えが来ない・失敗したときは、今までどおり保存する (`SYNTAX_CHECK_TIMEOUT_MS`)。
   *
   * 下書きから戻したままの中身か (#1057) は、答えが着いた時ではなく**実行した時**に見る。
   * 待つ間に打たれても、実行したのは戻したままの中身なので送らない。
   */
  scheduleCheckedSave(
    files: SketchFiles,
    verdict: Promise<SkippedRun | null>
  ): void {
    const token = this.#runToken;
    const restoredOnly = this.#restoredOnly;
    const answer = new Promise<SkippedRun | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), SYNTAX_CHECK_TIMEOUT_MS);
      verdict.then(
        (reason) => {
          clearTimeout(timer);
          resolve(reason);
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        }
      );
    });
    this.#checkedRuns = this.#checkedRuns
      .then(() => answer)
      .then((reason) => {
        if (token !== this.#runToken) return;
        if (reason !== null) this.skipRun(reason);
        else if (!restoredOnly) this.scheduleSave(files);
      });
  }

  /**
   * 実行した中身を自動保存から外す (#959)。`scheduleSave` の代わりに呼ぶ。
   *
   * 構文エラーのある中身は動かないので、「動かした形」の履歴 (要件 3.2) にも、
   * ライブの観覧者に届ける版にも入れない。ライブは保存を経由するので、観覧者には
   * 直前の動く版が映り続ける。
   *
   * **予約していた前の実行は取り消さない**。前の実行は動いた版で、全版を残す方針
   * (#908 の決定 1) では残す版であり、観覧者に映し続ける「直前の動く版」でもある。
   * 明示の保存 (`saveNow`) は外さない — 作者が送ると決めた中身は、構文エラーがあっても送る。
   *
   * 外したことは `SaveState.skippedRun` で知らせる。Gist がまだ無い作品はそもそも
   * 自動保存しないので、外したとは言わない。
   */
  skipRun(reason: SkippedRun): void {
    if (this.#status === "frozen" || this.#gist === null) return;
    if (this.#skippedRun === reason) return;
    this.#skippedRun = reason;
    this.#onState(this.state);
  }

  #clearSkippedRun(): void {
    if (this.#skippedRun === null) return;
    this.#skippedRun = null;
    this.#onState(this.state);
  }

  /**
   * 実行した中身が保存済みの版と同じか。版の中身が分からなければ、開いてから・最後に
   * 送ってから変更が無いか (`#dirty`) で見る (実行した中身はその時点の編集内容)。
   */
  #unchanged(files: SketchFiles): boolean {
    return this.#baseFiles === null
      ? !this.#dirty
      : sameSketchFiles(files, this.#baseFiles);
  }

  /**
   * 今すぐ保存する。初回は `meta` (タイトルと公開範囲) が要る。
   *
   * 失敗しても投げない。保存できないことは分岐の一つで、編集を止める理由にはならない。
   */
  saveNow(meta: SketchMeta | null = null): Promise<void> {
    this.#clearTimer();
    if (this.#status === "frozen") return Promise.resolve();
    // 明示の保存はその時点の編集内容を送る。予約していた実行の中身はそれより古い。
    this.#pendingRun = null;
    // 作者が送ると決めた。外した実行の中身も、変わっていればこの保存に入る (#959)。
    // 答えを待っている実行も、この保存が送る中身より古い。
    this.#runToken += 1;
    this.#clearSkippedRun();
    // 明示の保存は、同意が要ると断られた後でも送る (同意した後のやり直しもここを通る)。
    this.#termsBlocked = false;
    // 戻した下書きを送ると本人が決めた。以後の実行は普段どおり自動保存する (#1057)。
    this.#restoredOnly = false;
    // 変わっていないなら送らない。同じ内容のリビジョンは履歴を読みにくくする。
    if (!this.#dirty && this.#gist !== null) return Promise.resolve();
    return this.#save("explicit", meta);
  }

  /**
   * 予約中の自動保存を捨てる。ページを離れるときなど。
   *
   * レート制限が明けるのを待つ送信 (#705) は捨てない。待ちは分の単位なので、その間に
   * ページを一度隠しただけで、「自動で保存します」と言った保存が無くなってしまう。
   */
  cancelScheduled(): void {
    this.#clearTimer();
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  /**
   * 送る。`source` は何を送るか — 自動保存 (`run`) は最後に実行した中身、明示の保存
   * (`explicit`) はその時点の編集内容 (#665)。
   */
  async #save(
    source: "run" | "explicit",
    meta: SketchMeta | null
  ): Promise<void> {
    if (this.#rateLimited()) {
      // 押した時点の中身を、明けたときに送る分にする。自動保存の分はもう持っている。
      if (source === "explicit") this.#holdForRateLimit(this.#getFiles());
      else this.#holdForRateLimit(this.#pendingRun);
      return;
    }

    // 走っている保存があれば、その着地を待ってからもう一度送る。同時に 2 本
    // 走らせると、遅い方の古い内容が新しいリビジョンとして残りうる。実行の中身は
    // `#pendingRun` に残っているので、明示の保存だけ印を付ける。
    if (this.#inFlight !== null) {
      if (source === "explicit") this.#again = true;
      return this.#inFlight;
    }

    const run = this.#perform(source, meta).finally(() => {
      this.#inFlight = null;
    });
    this.#inFlight = run;
    await run;

    if (this.#status === "error" || this.#status === "frozen") {
      this.#again = false;
      return;
    }
    if (this.#again) {
      this.#again = false;
      if (this.#dirty) await this.#save("explicit", null);
      return;
    }
    // 通信の間に実行した。間引きの待ちが終わっていれば、ここで送る (待ちの途中なら
    // 待ちの終わりに送られる)。
    if (this.#pendingRun !== null && this.#timer === null) {
      await this.#save("run", null);
    }
  }

  async #perform(
    source: "run" | "explicit",
    meta: SketchMeta | null
  ): Promise<void> {
    const generation = this.#generation;
    this.#emit("saving");
    // 送ると決めた時点の中身を採る。自動保存は実行した中身で、その後に打った分は
    // 送らずに未送信として残す (#665)。
    const current = this.#getFiles();
    const files =
      source === "run" && this.#pendingRun !== null
        ? this.#pendingRun
        : current;
    this.#pendingRun = null;
    this.#dirty = !sameSketchFiles(files, current);

    try {
      let sketchId = this.#sketchId;
      if (sketchId === null) {
        const created = await this.#createSketch(meta);
        if (created === null) return;
        if (generation !== this.#generation) return;
        sketchId = created.id;
        this.#sketchId = sketchId;
        this.#onCreated?.(sketchId, {
          visibility: created.visibility,
          title: created.title,
        });
      }

      const response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/files`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          // 編集元の版 (#664)。初回 (Gist がまだ無い) は比べる版が無い。明示の保存は、
          // Gist へ後から送る作品で間隔を待たずに送ってもらう (`urgent` — #1017)。
          body: JSON.stringify(
            this.#gist === null
              ? { files }
              : {
                  files,
                  baseRevision: this.#gist.revision,
                  ...(source === "explicit" ? { urgent: true } : {}),
                }
          ),
        }
      );

      // 通信の間に別の作品へ切り替わっていたら、この結果は今の状態ではない。ただし
      // レート制限と保存の上限は利用者に掛かるので、切り替わっていても覚える
      // (#705 / #960)。
      if (generation !== this.#generation && response.status !== 429) return;

      if (!response.ok) {
        const failure = await describeFailure(response);
        const limited = saveLimitOf(failure.code);
        if (limited !== null) {
          this.#startRateLimit(response.headers.get("Retry-After"), limited);
        }
        if (generation !== this.#generation) return;
        if (limited !== null) {
          // 送れなかった中身を、明けたときに送る分として残す。通信の間に保存を押した・
          // 実行したなら、新しいそちらを送る。
          this.#holdForRateLimit(
            this.#again ? this.#getFiles() : (this.#pendingRun ?? files)
          );
          return;
        }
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
        if (
          failure.code === "revision_conflict" &&
          failure.currentRevision !== null
        ) {
          this.#conflicted = true;
          // 自動保存だったなら、送れなかった実行の中身を残す。合わせるものが無くて
          // 送り直すとき (`resend`) に、後から打った分を混ぜずに送るため (#665)。
          if (source === "run") this.#pendingRun = files;
          this.#fail(failure.message);
          this.#onConflict?.(failure.currentRevision);
          return;
        }
        this.#fail(failure.message);
        return;
      }

      const body = (await response.json()) as {
        gist?: unknown;
        sketch?: unknown;
        sync?: unknown;
      };
      // 2xx でも、できた版が読めなければ保存できたとは言わない (#833)。言うと下書きが
      // 消え、何も書けていなかったときに手元の変更が画面にしか残らない。本番の更新を
      // またいで応答の形が変わったときや、保存のエンドポイントでないものが答えたときにあたる。
      // 本当は書けていたなら、次の保存は版の食い違い (初回なら版の欠け) として断られ、
      // 合わせて送り直すか、読み直して下書きから戻せる。
      const gist = readSavedGist(body.gist);
      if (gist === null) {
        this.#fail(UNCONFIRMED_SAVE_MESSAGE);
        return;
      }
      // 保存の間に同じタブの名前の書き戻しが版を進めていれば、新しい世代の方を残す (#778)。
      this.#gist = newerGist(this.#gist, gist);
      // Gist へ後から送る作品なら、同期の様子が載る (#1041)。手動保存の版は届くまで
      // 「確定待ち」。載っていなければ (PATCH の経路・前の版のサーバー) 今までどおり何も言わない。
      const view = readSyncView(body.sync);
      this.#setSync(
        view,
        view !== null && source === "explicit" ? gist.revision : null
      );
      if (typeof body.sketch === "object" && body.sketch !== null) {
        this.#onListingHold?.(readListingHold(body.sketch));
      }
      this.#limitStreak = 0;
      this.#savedAt = Date.now();
      // 着地に渡すのは、送ると決めた時点で採った中身 (#334)。
      this.#savedFiles = files;
      // 送った中身が新しい版の中身。次の競合はここを基準に突き合わせる (#664)。
      this.#baseFiles = files;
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
      sketch?: { id?: string; visibility?: unknown; title?: unknown };
    };
    const id = body.sketch?.id;
    if (typeof id !== "string") {
      this.#fail("保存できませんでした (応答を解釈できません)");
      return null;
    }
    const visibility = body.sketch?.visibility;
    const title = body.sketch?.title;
    return {
      id,
      visibility: isVisibility(visibility)
        ? visibility
        : (meta?.visibility ?? null),
      title:
        typeof title === "string" && title !== ""
          ? title
          : (meta?.title.trim() ?? null),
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

  /** GitHub のレート制限か保存の上限が明けるのを待っているか (#705 / #960)。 */
  #rateLimited(): boolean {
    if (this.#limitedUntil === null) return false;
    if (Date.now() < this.#limitedUntil) return true;
    // 端末が眠っている間に明けると、タイマーより先にここへ来ることがある。
    this.#clearRateLimit();
    return false;
  }

  /**
   * レート制限で断られた。明けるまで送るのを止める (#705)。
   *
   * 待つのは断った側の示す秒数 (`Retry-After`)。GitHub に待ったのにまた断られたら、
   * 倍々に延ばす (1 時間まで。GitHub がそれより長く言えば、そちらに従う)。p5stage の
   * 保存の上限 (`quota`) は、次の枠が空く時刻をサーバーが数えて返すので延ばさない (#960)。
   */
  #startRateLimit(retryAfter: string | null, kind: SaveLimit): void {
    const parsed = Number(retryAfter);
    const base =
      Number.isFinite(parsed) && parsed > 0
        ? parsed
        : RATE_LIMIT_DEFAULT_SECONDS;
    let wait = base;
    if (kind === "github") {
      const backoff = Math.min(
        base * 2 ** this.#limitStreak,
        RATE_LIMIT_MAX_BACKOFF_SECONDS
      );
      this.#limitStreak += 1;
      wait = Math.max(base, backoff);
    }

    this.#clearRateLimit();
    this.#limitKind = kind;
    const waitMs = wait * 1000;
    this.#limitedUntil = Date.now() + waitMs;
    this.#limitTimer = setTimeout(() => this.#resumeAfterRateLimit(), waitMs);
  }

  #clearRateLimit(): void {
    this.#limitedUntil = null;
    if (this.#limitTimer === null) return;
    clearTimeout(this.#limitTimer);
    this.#limitTimer = null;
  }

  /**
   * 制限が明けるまで送らずに持っておき、いつ保存するかを理由として出す (#705)。
   *
   * 持つのは Gist ができている作品の中身だけ。最初の 1 回は必ず本人の操作で作る
   * (ADR 0010 決定 5) ので、明けてからもう一度押してもらう。
   */
  #holdForRateLimit(files: SketchFiles | null): void {
    const saved = this.#gist !== null;
    this.#pendingRun = saved ? files : null;
    // 出すのは分まで。秒を切り捨てると、言った時刻に押しても断られる。
    const until =
      Math.ceil((this.#limitedUntil ?? Date.now()) / MINUTE_MS) * MINUTE_MS;
    const reason =
      this.#limitKind === "quota"
        ? QUOTA_LIMITED_MESSAGE
        : "GitHub の利用制限に達しました";
    this.#fail(
      `${reason}。${formatSavedAt(until)} を過ぎたら` +
        (saved ? "自動で保存します" : "、もう一度保存してください")
    );
  }

  /** 制限が明けた。待つ間に持っていた中身があれば 1 回だけ送る (#705)。 */
  #resumeAfterRateLimit(): void {
    this.#clearRateLimit();
    if (this.#pendingRun !== null) {
      // 間引きの待ちの途中でも、送る中身は同じ。残すと続けて 2 回送る。
      this.#clearTimer();
      void this.#save("run", null);
      return;
    }
    // 送るものが無い (保存済みの中身へ戻した・まだ Gist が無い)。待ちの理由だけ下ろす。
    if (this.#status === "error") {
      this.#emit(this.#gist === null ? "unsaved" : "dirty");
    }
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

  /**
   * 同期の様子を書き直し、届いたかの確かめ直しを最初の間隔からやり直す (#1041)。描くのは
   * 呼び出し側 (続けて状態を出す)。
   *
   * `confirmRevision` は確定を待つ手動保存の版。立てたら、その版がもう届いていれば
   * (控えが空) 確定、まだなら確定待ち。
   */
  #setSync(view: SyncView | null, confirmRevision: string | null): void {
    this.#syncEpoch += 1;
    this.#confirmRevision = view === null ? null : confirmRevision;
    this.#sync =
      view === null
        ? null
        : {
            ...view,
            confirmed: confirmRevision === null ? null : view.pending === 0,
          };
    this.#stopSyncWatch();
    if (!watchesSync(this.#sync)) return;
    this.#syncDelay = SYNC_CHECK_FIRST_MS;
    this.#syncTimer = setTimeout(() => void this.#checkSync(), this.#syncDelay);
  }

  #stopSyncWatch(): void {
    if (this.#syncTimer === null) return;
    clearTimeout(this.#syncTimer);
    this.#syncTimer = null;
  }

  /** 次の確かめ直しを、間隔を延ばして予約する。 */
  #rewatchSync(): void {
    this.#syncDelay = nextSyncCheckDelay(this.#syncDelay);
    this.#syncTimer = setTimeout(() => void this.#checkSync(), this.#syncDelay);
  }

  /**
   * 届いたかを確かめ直す (#1041)。答えを受けて同期の様子を改め、まだ待てば届くなら間隔を
   * 延ばしてもう一度。**投げない**。
   *
   * 4xx (ログインが切れた・作品が無い・前の版のサーバーで口が無い) ではやめる。何度引いても
   * 同じ答えになる。通信の失敗と 5xx は間隔を延ばして続ける。
   */
  async #checkSync(): Promise<void> {
    this.#syncTimer = null;
    const sketchId = this.#sketchId;
    if (sketchId === null || this.#sync === null) return;
    // 保存が飛んでいれば、その応答が様子を書き直して確かめ直しもやり直す。着地しなかった
    // (失敗した) ときのために、間隔を延ばして予約だけしておく。
    if (this.#inFlight !== null) {
      this.#rewatchSync();
      return;
    }
    const epoch = this.#syncEpoch;
    const revision = this.#confirmRevision;
    const query =
      revision === null ? "" : `?revision=${encodeURIComponent(revision)}`;
    let body: { sync?: unknown; delivered?: unknown } | null;
    try {
      const response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/sync${query}`,
        { headers: { Accept: "application/json" } }
      );
      if (epoch !== this.#syncEpoch) return;
      if (response.status >= 400 && response.status < 500) return;
      if (!response.ok) {
        this.#rewatchSync();
        return;
      }
      body = (await response.json().catch(() => null)) as typeof body;
    } catch {
      if (epoch === this.#syncEpoch) this.#rewatchSync();
      return;
    }
    if (epoch !== this.#syncEpoch) return;

    const view = readSyncView(body?.sync);
    const previous = this.#sync;
    this.#sync =
      view === null
        ? null
        : {
            ...view,
            confirmed:
              revision === null
                ? null
                : previous?.confirmed === true || body?.delivered === true,
          };
    if (!sameSync(previous, this.#sync)) this.#onState(this.state);
    if (watchesSync(this.#sync)) this.#rewatchSync();
  }
}

/** 同期の様子が同じか。同じなら描き直さない (読み上げの `status` が言い直さないように)。 */
function sameSync(a: SaveSync | null, b: SaveSync | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.pending === b.pending &&
    a.stopped === b.stopped &&
    a.signedOut === b.signedOut &&
    a.confirmed === b.confirmed
  );
}

/**
 * 保存の応答の版 (`gist`) を読む。保存できたと言ってよいのは、これが読めたときだけ (#833)。
 * 読むのは画面が使う値 (id・url・revision と、あれば committedAt) だけ。
 */
function readSavedGist(value: unknown): SavedGist | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, url, revision, committedAt } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "") return null;
  if (typeof url !== "string") return null;
  if (typeof revision !== "string" || revision === "") return null;
  return typeof committedAt === "number" || committedAt === null
    ? { id, url, revision, committedAt }
    : { id, url, revision };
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
  /** 版の食い違い (`revision_conflict`) で断られたときの今の版 (#664)。 */
  readonly currentRevision: string | null;
}> {
  // 本文は 1 度しか読めない。規約の判定と今の版の両方をここから取る。
  const body: unknown = await response.json().catch(() => null);
  const { code, message, termsVersion } = readApiFailure(body);
  const revision = (body as { currentRevision?: unknown } | null)
    ?.currentRevision;
  const currentRevision = typeof revision === "string" ? revision : null;
  const base = { code, termsVersion, currentRevision };
  if (message !== null) return { ...base, message };
  if (termsVersion !== null) {
    return { ...base, message: TERMS_REQUIRED_MESSAGE };
  }
  if (response.status === 401) {
    return {
      ...base,
      message: "ログインが切れました。ログインし直してください",
    };
  }
  return { ...base, message: `保存できませんでした (${response.status})` };
}
